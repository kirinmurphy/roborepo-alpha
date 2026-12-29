// The list of every bounded local store: where it lives, what shape it is, and what bounds it.
//
// One registry so that adding a store means one entry here rather than a new hand-rolled cap plus a
// new doctor check plus a new CLI branch. `maintenance stores`, the doctor checks, and the portal
// Monitoring row all read this.
//
// stateRoot is a parameter rather than an import, matching historyPathFor in
// modules/developer-runtime/history.mjs and settingsPathFor in its settings.mjs. That is what makes the
// whole registry testable against a temp directory with no environment juggling.

import os from "node:os";
import path from "node:path";

export const LOG_SHAPE = "log";
export const FILE_SET_SHAPE = "file-set";
export const FOLDER_SET_SHAPE = "folder-set";
export const SCRATCH_STORE_ID = "scratch";
export const SIDE_SESSION_NOTES_STORE_ID = "side-session-notes";
export const TELEMETRY_COLLECTOR_STORE_ID = "telemetry-collector";
export const CI_RECORD_STORE_ID = "delivery-ci-records";
export const FOLLOW_UP_STORE_ID = "delivery-follow-up";
export const LANDING_PROOF_TIMES_STORE_ID = "worktree-landing-proof-times";

const MB = 1024 * 1024;

// Bounds are stated here, not in the stores that write them, so every cap is visible in one place
// and a store cannot quietly disagree with the value doctor reports for it.
//
// A null dimension means that dimension does not apply — not "unlimited by oversight". Every entry
// must have at least one non-null bound; assertBounded enforces it and the test asserts it, which
// is what stops a future store from being registered without one.
// `package` names the package whose feature writes a store, for a store only that package fills;
// a store without one is written by RoboRepo itself. The portal lists a package's store only while
// that package is on or the store holds data.
// `home` locates the one store that is not under the state root: the Claude desktop app's
// side-session notes. It defaults to the account's home, like the rest of roborepo's paths.
export function retentionStores(stateRoot, { home = os.homedir() } = {}) {
  return [
    {
      id: "worktree-removal-log", label: "Worktree removals", shape: LOG_SHAPE,
      target: path.join(stateRoot, "worktree-cleanup", "removals.jsonl"),
      policy: { maxAgeDays: 30, maxBytes: 2 * MB, floorBytes: 0, keepFraction: null },
      description: "Permanent worktree removal outcomes; never removal authority.",
    },
    {
      id: "worktree-cleanup-transactions", label: "Worktree cleanup transactions", shape: FILE_SET_SHAPE,
      target: path.join(stateRoot, "worktree-cleanup", "transactions"),
      policy: { maxAgeDays: 7, maxBytes: 5 * MB, floorBytes: 0, keepFraction: null },
      description: "One-use discard receipts and pending branch retirement records.",
    },
    {
      id: LANDING_PROOF_TIMES_STORE_ID, label: "Worktree landing check times", shape: FILE_SET_SHAPE,
      target: path.join(stateRoot, "worktree-cleanup", "landing-proofs"),
      // One small file per repo, rewritten by every sweep, so its mtime is that repo's last sweep.
      policy: { maxAgeDays: 30, maxBytes: 1 * MB, floorBytes: 0, keepFraction: null },
      description: "When each worktree was last checked for landed work, so a time-limited sweep starts with the oldest.",
    },
    {
      id: "developer-runtime-history",
      label: "Runtime history",
      shape: LOG_SHAPE,
      target: path.join(stateRoot, "developer-runtime", "history.jsonl"),
      // Matches DEFAULT_RETENTION_DAYS/HISTORY_MAX_BYTES/HISTORY_COMPACT_FLOOR_BYTES.
      //
      // maxAgeDays here is the DEFAULT. The live value is a user preference
      // (preferences.historyRetentionDays, 1-365, see modules/developer-runtime/settings-schema.mjs), so
      // this entry declares `preferenceKey` and callers pass the resolved value through
      // resolveStorePolicy. Reporting surfaces that have no settings loaded still show a truthful
      // default rather than nothing.
      policy: { maxAgeDays: 14, maxBytes: 2 * MB, floorBytes: 64 * 1024, keepFraction: null },
      preferenceKey: "historyRetentionDays",
      description: "App health, origin, and exposure transitions.",
    },
    {
      id: "telemetry-spool-claude",
      package: "telemetry",
      label: "Telemetry spool (claude)",
      shape: LOG_SHAPE,
      target: path.join(stateRoot, "telemetry", "spool", "claude.jsonl"),
      // Unchanged from SPOOL_MAX_BYTES/SPOOL_KEEP_FRACTION. No age dimension: the spool is a drain
      // buffer, so an old record is not stale, only undrained.
      policy: { maxAgeDays: null, maxBytes: 25 * MB, floorBytes: 0, keepFraction: 0.7 },
      description: "Per-event session capture awaiting analysis.",
    },
    {
      id: "telemetry-spool-codex",
      package: "telemetry",
      label: "Telemetry spool (codex)",
      shape: LOG_SHAPE,
      target: path.join(stateRoot, "telemetry", "spool", "codex.jsonl"),
      policy: { maxAgeDays: null, maxBytes: 25 * MB, floorBytes: 0, keepFraction: 0.7 },
      description: "Per-event session capture awaiting analysis.",
    },
    {
      id: "telemetry-markers",
      package: "telemetry",
      label: "Telemetry markers",
      shape: LOG_SHAPE,
      target: path.join(stateRoot, "telemetry", "events", "markers.jsonl"),
      // Untuned runaway guard. Markers are user-authored and measured in hundreds of bytes, so this
      // is orders of magnitude above steady state by design.
      policy: { maxAgeDays: null, maxBytes: 5 * MB, floorBytes: 0, keepFraction: null },
      description: "User-authored change annotations.",
    },
    {
      id: "telemetry-snapshots",
      package: "telemetry",
      label: "Telemetry snapshots",
      shape: FILE_SET_SHAPE,
      target: path.join(stateRoot, "telemetry", "snapshots"),
      policy: { maxAgeDays: null, maxBytes: 5 * MB, floorBytes: 0, keepFraction: null },
      description: "Content-addressed configuration snapshots referenced by markers.",
    },
    {
      id: "telemetry-experiments",
      package: "telemetry",
      label: "Telemetry experiments",
      shape: FILE_SET_SHAPE,
      target: path.join(stateRoot, "telemetry", "experiments"),
      // Bytes, not age: an experiment is a live mutable record, and expiring one mid-run by mtime
      // would discard the definition its end marker still refers to.
      policy: { maxAgeDays: null, maxBytes: 5 * MB, floorBytes: 0, keepFraction: null },
      description: "Live experiment definitions pairing start and end markers.",
    },
    {
      id: TELEMETRY_COLLECTOR_STORE_ID,
      label: "Telemetry session cursors",
      shape: FILE_SET_SHAPE,
      target: path.join(stateRoot, "telemetry", "collector"),
      // Per-session working state for telemetry capture: transcript parse offsets, token-delta
      // totals, phase-inference activity, the cached config snapshot id, tool-call start stamps,
      // and derived call-id counters. Capture rewrites a session's cursors on every hook event, so
      // a file's mtime is that session's last activity; a file only goes stale once its session
      // stops. 30 days matches how long Claude Code keeps a transcript to resume by default
      // (cleanupPeriodDays). A session resumed after its cursors are gone still captures
      // correctly: the transcript is re-parsed from the start, and only that session's first
      // token delta and phase signals restart from zero. Pruned when a session starts, never on
      // the per-tool-call path. The byte cap is a backstop: two months of use measured about 1.2 MB
      // of content across 5,700 files (disk use is far higher, since each file fills a block), so
      // the file count is what the age bound keeps in check.
      policy: { maxAgeDays: 30, maxBytes: 50 * MB, floorBytes: 0, keepFraction: null },
      filter: isTelemetryCollectorFile,
      package: "telemetry",
      description: "Per-session cursors telemetry capture keeps between hook events.",
    },
    {
      id: "browser-evidence",
      package: "feature-verification",
      label: "Browser evidence",
      shape: FILE_SET_SHAPE,
      target: path.join(stateRoot, "browser", "evidence"),
      // Screenshots, videos, and traces from `roborepo browser run`. Evidence only has to outlive
      // the conversation that cites it, so age is the real policy; the byte cap is a backstop for
      // video, which dominates size. Pruned when a run starts, never mid-run, so a run's own
      // artifacts always survive to be cited.
      policy: { maxAgeDays: 14, maxBytes: 250 * MB, floorBytes: 0, keepFraction: null },
      filter: isBrowserEvidenceFile,
      description: "Screenshots, recordings, and traces captured as verification evidence.",
    },
    {
      id: CI_RECORD_STORE_ID,
      label: "Pull request CI records",
      shape: FILE_SET_SHAPE,
      target: path.join(stateRoot, "delivery", "ci"),
      // One small file per pull request, rewritten on every read of a CI wait, so a file's mtime is
      // that pull request's last activity. Pruned when a new pull request's file is written.
      policy: { maxAgeDays: 14, maxBytes: 5 * MB, floorBytes: 0, keepFraction: null },
      description: "What the last CI wait on each pull request learned.",
    },
    {
      id: FOLLOW_UP_STORE_ID,
      package: "pr-followup",
      label: "Pull request follow-up records",
      shape: FILE_SET_SHAPE,
      target: path.join(stateRoot, "delivery", "follow-up"),
      // One small file per pull request, branch, or session: which session has it, what sessions were
      // already told, and what a session's last message began. Pruned like the CI records.
      policy: { maxAgeDays: 14, maxBytes: 5 * MB, floorBytes: 0, keepFraction: null },
      description: "Which session follows up on each pull request, the notes already given, and what each session's last message began.",
    },
    {
      id: SCRATCH_STORE_ID,
      label: "Agent scratch",
      shape: FOLDER_SET_SHAPE,
      target: scratchRoot(stateRoot),
      // One folder per plan or topic, handed out by `roborepo scratch <name>`, which prunes this
      // store on every call. A folder untouched for 14 days is done with; work that must last
      // longer belongs in the plan or the repo. The byte cap is the backstop, and it spares folders
      // changed in the last hour (FOLDER_SET_BYTE_CAP_SPARE_MS).
      policy: { maxAgeDays: 14, maxBytes: 500 * MB, floorBytes: 0, keepFraction: null },
      description: "Temporary folders agents share between sessions.",
    },
    {
      id: SIDE_SESSION_NOTES_STORE_ID,
      label: "Claude side-session notes",
      shape: FOLDER_SET_SHAPE,
      target: sideSessionNotesRoot(home),
      // One folder per group of Claude desktop sessions, where the app tells side sessions to leave
      // findings for each other. The app never removes them, so roborepo does: pruned when a Claude
      // session starts. Notes only matter while their sessions are working; 14 days unchanged
      // matches the scratch store, and the byte cap is the same backstop.
      policy: { maxAgeDays: 14, maxBytes: 500 * MB, floorBytes: 0, keepFraction: null },
      description: "Hand-over notes the Claude desktop app's side sessions leave for each other.",
    },
  ];
}

// The Claude desktop app's shared notes folder. Listed in the manifest's temporaryLocations too;
// scripts/test/temporary-locations-check.mjs asserts the two agree.
export function sideSessionNotesRoot(home = os.homedir()) {
  return path.join(home, "Library", "Application Support", "Claude", "side-session-notes");
}

// The scratch folder's location, shared by the registry entry and the scratch command.
export function scratchRoot(stateRoot) {
  return path.join(stateRoot, "scratch");
}

// Evidence files are flat (`<run-id>-<n>-<type>.<ext>`) so the file-set measurement applies as is;
// the filter keeps anything else that lands in the directory out of the count.
export function isBrowserEvidenceFile(name) {
  return /\.(png|webm|zip)$/.test(name);
}

// The cursor kinds telemetry capture (scripts/cli/telemetry-capture.mjs) and the transcript parser
// (scripts/harnesses/transcript-parse.mjs) write, each `<kind>-<hash>.json`. Anything else in the
// directory is left alone.
export function isTelemetryCollectorFile(name) {
  return /^(activity|callseq|cursor|snapshot|tool|transcript)-[0-9a-f]+\.json$/.test(name);
}

export function findRetentionStore(stateRoot, id, options = {}) {
  return retentionStores(stateRoot, options).find((store) => store.id === id) ?? null;
}

// Overlay a live user preference onto a store's declared default.
//
// The registry cannot read the preference itself: developer-runtime owns its settings file, and importing
// it here would point a leaf module at a feature module. So the store declares WHICH preference
// governs it and the caller — which already has the settings loaded — supplies the value.
//
// An out-of-range or missing value falls back to the declared default rather than throwing.
// Retention runs on the append path, and a hand-edited settings file must not be able to stop a
// store from being written to.
export function resolveStorePolicy(store, preferences = null) {
  if (!store.preferenceKey || !preferences) return store.policy;
  const value = preferences[store.preferenceKey];
  if (!Number.isInteger(value) || value < 1 || value > 365) return store.policy;
  return { ...store.policy, maxAgeDays: value };
}

// Every registered store must actually be bounded. Called by the test, and by the registry's own
// consumers, so an entry added with all-null bounds fails loudly instead of silently growing.
export function assertBounded(stores) {
  const unbounded = stores.filter(
    (store) => store.policy.maxAgeDays === null && store.policy.maxBytes === null,
  );
  if (unbounded.length > 0) {
    throw new Error(
      `retention registry: unbounded store(s): ${unbounded.map((store) => store.id).join(", ")}`,
    );
  }
  return stores;
}
