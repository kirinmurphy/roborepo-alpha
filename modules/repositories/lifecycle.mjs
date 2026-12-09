// Repository lifecycle: what state a persisted repository is in right now.
//
// Derived on every scan rather than stored. Two of the three states depend on whether a directory
// is readable *at this moment* — an unplugged drive changes the answer without the record changing
// at all — so persisting them would let the registry assert something that was true when it was
// written and false when it is read. The registry keeps the durable facts (firstSeenAt/lastSeenAt,
// which roots exist); this derives the observation.
//
// The distinction the whole module turns on is between LOOKING AND FINDING NOTHING and NOT BEING
// ABLE TO LOOK. Only the first is evidence a checkout is gone. Treating an unreadable parent as
// absence would mark every repository on an unmounted share as `stale` the moment it is unplugged.

import fs from "node:fs";
import path from "node:path";
import { isFixtureRepository } from "./dev-fixtures.mjs";
import { checkoutRootsFor } from "./registry.mjs";

export const LIFECYCLE_STATES = ["active", "idle", "stale"];

// 30 days. Measured from lastSeenAt — see ageOutCandidates below for why not from staleness.
export const AGE_OUT_MS = 30 * 24 * 60 * 60 * 1000;

// A single checkout's readability, as three outcomes rather than a boolean, because "I could not
// look" must never collapse into "it is not there".
//   present     - the directory and its .git both resolve
//   absent      - the checkout genuinely is not there, alone or deleted along with its parents
//   unreadable  - we could not look (unmounted share, unplugged drive, EACCES)
export function inspectCheckout(rootPath, { fsApi = fs } = {}) {
  try {
    fsApi.statSync(rootPath);
  } catch (err) {
    if (err?.code === "ENOENT") {
      // The checkout is not here. Whether that is evidence depends entirely on whether we could
      // read the directory that would contain it.
      const parent = path.dirname(rootPath);
      try {
        fsApi.statSync(parent);
        return { state: "absent", reason: "checkout directory no longer exists" };
      } catch (parentErr) {
        if (parentErr?.code === "ENOENT" && confirmedDeleted(rootPath, { fsApi })) {
          return { state: "absent", reason: "checkout directory no longer exists" };
        }
        return { state: "unreadable", reason: "parent directory is not readable" };
      }
    }
    // EACCES/EPERM/EIO and friends: we were blocked, not answered.
    return { state: "unreadable", reason: `checkout is not readable (${err?.code || "unknown"})` };
  }
  // The directory exists. A checkout without a .git entry is no longer a repository — that IS a
  // finding, not a failure to look. .git is a directory in a clone and a file in a worktree, so its
  // presence is what matters, not its type.
  try {
    fsApi.statSync(path.join(rootPath, ".git"));
  } catch (err) {
    if (err?.code === "ENOENT") return { state: "absent", reason: "no longer a git checkout" };
    return { state: "unreadable", reason: `.git is not readable (${err?.code || "unknown"})` };
  }
  return { state: "present", reason: null };
}

// Folders whose children are mounted drives, where a missing child means "not plugged in". Also
// matches "/", so a walk up the tree always ends here.
const MOUNT_PARENT = /^\/(Volumes|mnt|media(\/[^/]+)?|run\/media(\/[^/]+)?)?$/;

// Whether a missing checkout was deleted rather than unmounted. Judged by the nearest folder above it
// that still exists: one that holds mounted drives, or has no visible entries as an unused mount point
// usually has (Finder can leave a .DS_Store in one), proves nothing about what was below it.
//
// A share mounted outside the usual places whose empty mount point holds a visible file still reads as
// deleted. Telling that apart needs the volume recorded per checkout; until then such a repository
// returns the next time something runs in it.
function confirmedDeleted(rootPath, { fsApi = fs } = {}) {
  try {
    fsApi.statSync(rootPath);
    return false;
  } catch (err) {
    if (err?.code !== "ENOENT") return false;
  }
  for (let dir = path.dirname(rootPath); !MOUNT_PARENT.test(dir); dir = path.dirname(dir)) {
    try {
      return fsApi.readdirSync(dir).some((name) => !name.startsWith("."));
    } catch (err) {
      if (err?.code !== "ENOENT") return false;
    }
  }
  return false;
}

// The lifecycle state of one repository.
//
// `runningRepositoryIds` is the set resolved by the current scan — a repository with a live
// listener is `active` and nothing on disk needs consulting, which also keeps the common case free
// of filesystem calls.
//
// A repository is `stale` only when EVERY checkout was looked at and none survived. One readable
// checkout keeps it `idle`, and — critically — one *unreadable* checkout also keeps it `idle`,
// because an unreadable checkout is not evidence of anything.
export function deriveLifecycle(registry, repositoryId, { runningRepositoryIds = new Set(), fsApi = fs } = {}) {
  if (runningRepositoryIds.has(repositoryId)) {
    return { state: "active", reason: null, checkouts: [] };
  }
  const roots = checkoutRootsFor(registry, repositoryId);
  if (!roots.length) {
    // Known repository, no path ever recorded (registered by a source that never resolved a root).
    // Nothing was looked at, so this cannot be stale.
    return { state: "idle", reason: "no checkout path on record", checkouts: [] };
  }
  const checkouts = roots.map((root) => ({ ...root, ...inspectCheckout(root.path, { fsApi }) }));
  if (checkouts.some((c) => c.state === "present")) {
    return { state: "idle", reason: null, checkouts };
  }
  if (checkouts.some((c) => c.state === "unreadable")) {
    // Could not look. Never treat as absence, however many other checkouts are confirmed gone.
    const blocked = checkouts.find((c) => c.state === "unreadable");
    return { state: "idle", reason: blocked.reason, checkouts };
  }
  return { state: "stale", reason: checkouts[0].reason, checkouts };
}

// The repository that now owns every checkout this one used to, or null.
//
// This is the read side of a deliberate rename decision: when a checkout resolves
// to a new git identity the checkout REPOINTS and both records survive, because a renamed remote and
// a deleted-then-recloned directory produce identical stored data and a wrong merge hides one
// repository's work inside another. Nothing is merged automatically, and that still holds.
//
// What changed is that the superseded record became visible. While only running repositories were
// listed it never appeared; once persisted repositories render, a record whose every root has been
// repointed shows up as a full idle card beside the record that took its roots — two "roborepo"
// cards, one of which is a former remote nobody is using. deriveLifecycle cannot tell them apart on
// its own, because a fully-repointed record and a never-resolved one both have zero resolvable
// roots and both read as `idle`.
//
// So this reports the successor rather than acting on it — same discipline as priorRepositoryForRoot
// in the other direction. The caller decides whether to fold the card away, and the record itself is
// untouched and recoverable.
//
// Deliberately conservative. Null unless the record HAS roots (a record that never resolved one is
// not superseded, just unresolved), EVERY one of them is now owned by another repository, and they
// all agree on which. A record whose roots scattered across several successors is left alone: that
// is not a rename, and guessing which one wins is the merge this design refuses to make.
export function supersededBy(registry, repositoryId) {
  const record = registry?.repositories?.[repositoryId];
  const roots = record?.localRoots || [];
  if (!roots.length) return null;
  let successor = null;
  for (const root of roots) {
    const entry = registry.localRootPaths?.[root.rootId];
    // A root with no recorded path says nothing about ownership — it was never located, so it cannot
    // have been taken over. One of these is enough to stop the whole derivation.
    if (!entry) return null;
    if (entry.repositoryId === repositoryId) return null;
    // The successor must still exist; a pointer to a deleted record is not a successor.
    if (!registry.repositories?.[entry.repositoryId]) return null;
    if (successor && successor !== entry.repositoryId) return null;
    successor = entry.repositoryId;
  }
  return successor;
}

// Infer a successor for older records whose roots predate the localRootPaths index.
// The most recently seen root must belong to the successor, which must also have seen more roots
// than this record. Older abandoned roots do not prevent a match. The old record stops updating
// when its remote changes, so comparing its timestamps to the successor's creation cannot work.
//
// Return null when candidates are ambiguous. Callers may alias the records without merging them;
// keeping both records preserves the evidence if the user needs to undo the association.
export function renamedInto(registry, repositoryId) {
  const record = registry?.repositories?.[repositoryId];
  const roots = (record?.localRoots || []).filter((r) => r?.rootId);
  if (!roots.length) return null;
  // The directory in use when this record stopped being written to. Ties and missing timestamps fall
  // back to the last entry, which is the order roots were appended in.
  const newestRoot = roots.reduce((newest, r) => {
    const a = Date.parse(r.lastSeenAt ?? "");
    const b = Date.parse(newest.lastSeenAt ?? "");
    if (!Number.isFinite(a)) return newest;
    if (!Number.isFinite(b)) return r;
    return a >= b ? r : newest;
  });
  const mine = new Set(roots.map((r) => r.rootId));
  let match = null;
  for (const [otherId, other] of Object.entries(registry.repositories || {})) {
    if (otherId === repositoryId) continue;
    // An already-aliased record is not a target; following it would build a chain toward a record
    // that is itself pointing elsewhere.
    if (registry.aliases?.[otherId]) continue;
    const theirs = new Set((other?.localRoots || []).map((r) => r.rootId).filter(Boolean));
    if (!theirs.size) continue;
    // The directory this record was last working in has to be one the successor also knows.
    if (!theirs.has(newestRoot.rootId)) continue;
    // And the successor has to have gone on to see directories this record never did — otherwise
    // there is nothing marking which of the two is the later identity.
    if (theirs.size <= mine.size) continue;
    // Two candidates means the evidence does not name a single successor. Refuse rather than choose.
    if (match) return null;
    match = otherId;
  }
  return match;
}

// The most recent moment anything about this repository was observed. Roots and discoveries both
// carry lastSeenAt; the newest of them is the repository's.
export function lastSeenAtFor(record) {
  const stamps = [
    ...(record?.localRoots || []).map((r) => r.lastSeenAt),
    ...(record?.discoveries || []).map((d) => d.lastSeenAt),
  ].filter(Boolean);
  if (!stamps.length) return null;
  return stamps.reduce((newest, s) => (Date.parse(s) > Date.parse(newest) ? s : newest));
}

// Repositories auto-discovery picked up that are not worth remembering: every checkout is in a
// temporary folder, or every checkout was deleted. Auto-discovery adds a deleted one again the next
// time something runs in it.
//
// Anything the user decided about a repository keeps it: a folder they added, a pin, hiding or
// restoring it, an enrollment, worktree cleanup, or an alias.
export function throwawayRepositoryIds(registry, { isTemporary = () => false, fsApi = fs } = {}) {
  return Object.entries(registry.repositories || {})
    .filter(([id, record]) => {
      if (isFixtureRepository(id) || !onlyAutoDiscovered(record) || hasUserDecision(registry, id, record)) return false;
      const roots = checkoutRootsFor(registry, id);
      // A root with no path, or one another repository took over, is missing here and proves nothing.
      if (!roots.length || roots.length !== record.localRoots.length) return false;
      if (roots.every((root) => isTemporary(root.path))) return true;
      // A repository known only by linked worktrees can still have its main checkout somewhere.
      return roots.some((root) => root.kind !== "worktree") && roots.every((root) => confirmedDeleted(root.path, { fsApi }));
    })
    .map(([id]) => id);
}

// Agent sessions (telemetry) only add evidence to a repository a source already found.
function onlyAutoDiscovered(record) {
  return record.discoveries.some((discovery) => discovery.source === "developer-runtime")
    && record.discoveries.every((discovery) => ["developer-runtime", "telemetry"].includes(discovery.source));
}

function hasUserDecision(registry, id, record) {
  return record.pinned === true
    || record.visibility === "hidden"
    || Boolean(record.restoredAt)
    || Boolean(record.worktreeCleanup)
    || Object.keys(record.enrollments).length > 0
    || Object.entries(registry.aliases || {}).some(([from, to]) => from === id || to === id);
}

// Repositories that should drop out of the normal list because they have not been seen in 30 days.
//
// Two rules that look like edge cases but are the point:
//
// 1. Ageing measures lastSeenAt, NOT time spent stale. A repository on an unplugged drive becomes
//    stale immediately, but it is still one you use; ageing on staleness would hide it within days
//    of unplugging. Ageing on last-seen hides it only if you genuinely stop using it.
//
// 2. A record with no lastSeenAt at all NEVER ages out. "Never seen" is not "seen long ago" — such
//    records exist (registered by a source that never resolved a root), and treating a missing
//    timestamp as infinitely old would hide them all on the first sweep.
//
// This returns candidates rather than hiding them, so the caller owns the write and a repository
// the user explicitly un-hid is not re-hidden behind their back.
export function ageOutCandidates(registry, { now = Date.now(), ageOutMs = AGE_OUT_MS } = {}) {
  const out = [];
  for (const [id, record] of Object.entries(registry.repositories || {})) {
    if (record.visibility === "hidden") continue;
    const lastSeen = lastSeenAtFor(record);
    if (!lastSeen) continue; // Never seen is not seen long ago.
    if (now - Date.parse(lastSeen) > ageOutMs) out.push({ repositoryId: id, lastSeenAt: lastSeen });
  }
  return out;
}
