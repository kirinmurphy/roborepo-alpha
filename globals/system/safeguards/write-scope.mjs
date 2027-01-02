import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// The write-scope decision: the platform's `repo-write-boundary` behavior, judged for one file read or
// write. Harness-neutral: a protocol turns its harness's file-tool input into a request
// ({ kind: 'file-read' | 'file-write', filePath, cwd }) and supplies a context, then turns the
// decision ({ decision, reason }) back into its harness's answer. It sees file tools only: a shell
// command's writes are the sandbox's to bound. The context:
//
//   temporaryLocationsFor  the harness id whose manifest temporaryLocations apply
//   harnessHomes           the harness homes (~/.claude, ~/.codex): writes there defer, and no
//                          temporary location may hold or sit inside one
//   guardedProjectFiles    patterns (regular expressions, matched case-insensitively against the
//                          path from a folder named in it) for files in a checkout that decide what
//                          an agent may do, such as a harness's project settings
//   trustsWorktree         optional, (cwd, checkout root) => boolean: which other checkouts a write
//                          from cwd may land in. For a harness whose session works in a new worktree
//                          by path instead of moving into it
//
// The zone differs by operation, deliberately:
//
//   WRITES  are bounded to the checkout in use. A worktree is its own boundary; writing from a
//           worktree into its primary checkout prompts. That is how one session clobbers another's
//           in-flight work, and it is rare — isolation is the reason to branch in the first place.
//           Where the context supplies trustsWorktree, writes also reach the worktrees it accepts,
//           never the primary checkout.
//   READS   span the whole repository family: a worktree, its primary checkout, and its siblings.
//           Reading main to compare against a branch is routine and harmless, and prompting for it
//           would train approval reflex on an operation that never needed review.
//
// Anything outside gets the bucket the manifest assigns to `repo-write-boundary`.
//
// Reads are NOT unrestricted outside the family. An enumerated denylist (`read-secrets`) covers
// known credential material, but it cannot cover what it does not name — a tax document, a client
// repository under NDA. The perimeter is what handles unknown-sensitive files, which is why the
// denylist does not replace it.
//
// WHY A HOOK: the boundary is "the repository you are in", and a static permission rule cannot
// express that: rule paths are literal strings, and no anchor resolves to the current repository.
// So the boundary has to be decided at tool-call time. The static rules remain the coarse layer:
// they allow the temporary locations that are correct regardless of which repository is in use.
//
// COST: the repository root is found by walking up from cwd looking for `.git`, in-process. That
// is ~0.09ms per call, against ~155ms to spawn `git rev-parse --show-toplevel`. This runs on every
// file write, so the spawn is not affordable and the walk is.
//
// A worktree resolves to itself, not to its primary checkout: `.git` is a FILE there rather than a
// directory, and existsSync matches either. That is the intended behavior — work in a worktree
// should not silently write into the main checkout.
//
// DESIGN — "ask when unsure": every path this cannot judge defers and lets the existing permission
// rules decide. Returning `allow` on a bad parse would widen the scope this exists to narrow, and
// returning `deny` would break writes on any path it did not anticipate.

const DEFER = { decision: 'defer', reason: '' }

// Decides one file request.
export function decideFileRequest(request, context) {
  if (!request || (request.kind !== 'file-read' && request.kind !== 'file-write')) return DEFER
  if (typeof request.filePath !== 'string' || !request.filePath) return DEFER
  const platform = loadPlatform()
  const home = os.homedir()
  const isRead = request.kind === 'file-read'
  // cwd is the session's working directory, which may be a subdirectory of the checkout.
  const cwd = request.cwd || process.cwd()
  const root = repositoryRoot(cwd, home)
  // A path has two readings that can land in different places when a link precedes a `..`, in the
  // path or in a link's own text: the OS follows the link first, while a harness tool may drop
  // `x/..` as text before it writes (Claude Code's Write does), and Node's realpath tidies a link's
  // text the same way. Which one a harness uses is its own business, so both are judged and the
  // stricter answer wins: neither reading can carry a write past the boundary.
  const targets = [...new Set([realpath(path.resolve(request.filePath)), realpath(physicalPath(request.filePath))])]
  const situation = { context, platform, home, isRead, root, cwd }
  return targets
    .map((target) => decideTarget(target, situation))
    .reduce((strictest, answer) => (STRICTNESS[answer.decision] > STRICTNESS[strictest.decision] ? answer : strictest))
}

// How far each answer is from approving: a defer approves nothing, so it out-ranks an allow.
const STRICTNESS = { allow: 0, defer: 1, ask: 2, deny: 3 }

// Decides one resolved target.
function decideTarget(target, { context, platform, home, isRead, root, cwd }) {
  // The repository check comes FIRST, before the temporary locations. A checkout can live under a
  // temporary path — cloning into /tmp to test something is normal — and when it does, the
  // repository boundary is still the boundary that matters. Testing those first would hand back
  // "allowed" for every path in that clone, including writes into a sibling clone beside it.
  const zone = root ? (isRead ? repositoryFamily(root) : [root]) : []
  const inZone = zone.find((dir) => contains(dir, target)) ?? (isRead ? null : trustedCheckout(target, { context, home, root, cwd }))
  // A write that would change what the agent may do is never approved here; the harness's own
  // rules and protected-path prompts decide it.
  if (inZone && !isRead && guardedWriteTarget(target, home, context)) return DEFER
  if (inZone) {
    return {
      decision: 'allow',
      reason: inZone === root ? 'Inside the current repository.' : `Inside the same repository family (${inZone}).`,
    }
  }

  // Outside the current repository. A temporary location is allowed outright rather than left to
  // the static rules: the scopes render it, but whether a harness matches a `~/` rule whose path
  // holds a space ("Application Support") is undocumented, and this already knows the answer. It
  // allows only while the tool's gate and scope (write-files/write-scope, read-files/read-scope) are
  // on, so switching either off still takes effect, and a deny rule (read-secrets) out-ranks a hook's
  // allow.
  //
  // "In a temporary location" means a loose file there, though, not another checkout that happens
  // to live under it. A clone inside /tmp is still a repository, and writing into it from a
  // different repository is exactly the cross-repository write this exists to catch — so a target
  // with its own repository root is never treated as temporary. The target is already resolved, so a
  // link inside a temporary location is judged by where it points.
  const insideCheckout = repositoryRoot(path.dirname(target), home)
  const temporary = temporaryLocations(platform, context, home)
  if (!insideCheckout && temporary.some((dir) => inLocation(realpath(dir), target))) {
    if (!isRead && guardedWriteTarget(target, home, context, { managedState: false })) return DEFER
    const [gate, scope] = isRead ? ['read-files', 'read-scope'] : ['write-files', 'write-scope']
    if (bucketOf(platform, gate) !== 'allow' || bucketOf(platform, scope) !== 'allow') return DEFER
    return { decision: 'allow', reason: 'Inside a temporary location (manifest temporaryLocations).' }
  }
  // The harness homes and RoboRepo's own: correct to write whichever repository is in use, and
  // other hooks already annotate those writes, so prompting as well would be noise. Defer there.
  const managedHomes = [...(context.harnessHomes ?? []), path.join(home, '.roborepo')]
  if (!insideCheckout && managedHomes.some((dir) => contains(realpath(dir), target))) return DEFER

  // Not in a repository at all — there is no boundary to be outside of, so leave the decision to
  // the static rules rather than inventing one.
  if (!root) return DEFER

  const bucket = bucketOf(platform, 'repo-write-boundary')
  // "allow" means the platform has switched the boundary off; say nothing and let the static rules
  // apply, rather than emitting an allow that would out-rank them.
  if (!bucket || bucket === 'allow') return DEFER
  return {
    decision: bucket,
    reason: isRead
      ? `This path is outside the repository family you are working in (${root}). Reading here reaches files that are not part of this project.`
      : `This path is outside the repository you are working in (${root}). Writing here affects files that are not part of this checkout.`,
  }
}

// The root of the checkout holding `target`, when the context lets a write from this session land
// there, else null. The search starts at the target itself, so a request for the root folder matches.
function trustedCheckout(target, { context, home, root, cwd }) {
  if (!root || !context.trustsWorktree) return null
  const checkout = repositoryRoot(target, home)
  return checkout && context.trustsWorktree(cwd, checkout) ? checkout : null
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}

// The outside-the-repo decision is the platform's to set, not this check's to assume: it is the
// bucket on the `repo-write-boundary` behavior, layered with any personal override the same way
// every other permission is. The manifest is read from one place: the hook snapshot under the state
// root, which the CLI refreshes only in steps the developer approves (init, update, a package or
// permission change). It is never read from the application folder, an environment variable, or a
// hook's own location: in a development install those name a checkout agents edit, and an agent
// edit to the manifest would then change this check's decisions with nobody asked. The state root
// resolves the way the CLI's own does. Returns the manifest and the personal overrides layered on
// it, or null when the snapshot has none: the static rules then decide, as if this check were not
// installed.
function loadPlatform() {
  const stateDir = process.env.ROBOREPO_STATE_ROOT || path.join(os.homedir(), '.roborepo')
  const manifest = readJson(path.join(stateDir, 'hook-snapshot', 'manifests', 'inventory', 'agent-permissions.json'), null)
  if (!manifest?.behaviors?.some((b) => b.id === 'repo-write-boundary')) return null
  const overrides = readJson(path.join(stateDir, 'command-overrides.json'), {})
  return { manifest, overrides }
}

function bucketOf(platform, id) {
  const behavior = platform?.manifest.behaviors.find((b) => b.id === id)
  if (!behavior) return null
  return platform.overrides?.behaviors?.[id] || behavior.bucket
}

// The manifest's temporaryLocations for the harness the context names: the one list of folders
// agents use for temporary files, each with a cleanup, so reading and writing there never needs a
// prompt. TMPDIR joins it because it is a system temp folder whose path differs per process (a
// sandbox may point it elsewhere), unless the list gives that folder to other harnesses only: on
// macOS the hook's own TMPDIR is the per-user folder every app shares, which is not listed for Claude.
//
// An entry that is the home folder, a folder that holds it, or `/` is not a temporary folder at
// all: honoring it would allow every write under the home folder. Neither is one that holds a
// harness home or ~/.ssh (`~/*` holds them all), or that sits inside ~/.ssh or a harness home. Such
// an entry is ignored.
function temporaryLocations(platform, context, home) {
  const expandHome = (p) => (p === '~' ? home : p.startsWith('~/') ? path.join(home, p.slice(2)) : p)
  const listed = platform?.manifest.temporaryLocations ?? []
  const isOwn = (location) => (location.harnesses ?? []).includes(context.temporaryLocationsFor)
  const tmpdir = realpath(os.tmpdir())
  const holdsTmpdir = listed.filter((location) => (location.paths ?? [])
    .some((folder) => typeof folder === 'string' && inLocation(realpath(expandHome(folder)), tmpdir)))
  return [
    ...(holdsTmpdir.length && !holdsTmpdir.some(isOwn) ? [] : [os.tmpdir()]),
    ...listed
      .filter(isOwn)
      .flatMap((location) => location.paths ?? [])
      .filter((folder) => typeof folder === 'string')
      .map(expandHome)
      .filter((folder) => path.isAbsolute(folder))
      .map((folder) => path.resolve(folder))
      .filter((folder) => !holdsHome(folder, home) && !holdsHome(realpath(folder), home) && !reachesGuardedFolder(folder, home, context)),
  ]
}

function contains(dir, target) {
  return target === dir || target.startsWith(dir + path.sep)
}

// The folders no agent writes freely: ~/.ssh and each harness home (`closed`), and RoboRepo's own
// state folder, whose scratch folder alone is temporary. Each is listed as given and as resolved.
function guardedFolders(home, context) {
  const realHome = realpath(home)
  const both = (dir) => [dir, path.join(realHome, path.relative(home, dir))]
  return {
    closed: [path.join(home, '.ssh'), ...(context.harnessHomes ?? [])].flatMap(both),
    managed: both(path.join(home, '.roborepo')),
  }
}

// Whether a temporary-location pattern would cover a folder agents must not write freely: it holds
// ~/.ssh, a harness home, or ~/.roborepo, or it sits inside ~/.ssh or a harness home, or inside
// ~/.roborepo anywhere but its scratch folder.
function reachesGuardedFolder(pattern, home, context) {
  const want = pattern.replace(/[\\/]+$/, '')
  const { closed, managed } = guardedFolders(home, context)
  if ([...closed, ...managed].some((dir) => inLocation(want, dir))) return true
  if (closed.some((dir) => contains(dir, want))) return true
  return managed.some((dir) => want.startsWith(dir + path.sep) && !contains(path.join(dir, 'scratch'), want))
}

// Whether the home folder is `dir` or sits below it. `dir` may be a temporary-location pattern.
function holdsHome(dir, home) {
  const pattern = dir.replace(/[\\/]+$/, '')
  return [home, realpath(home)].some((folder) => inLocation(pattern, folder))
}

// Files a write must not reach on this check's approval, because they decide what the agent may do
// or run code outside the sandbox: Git's own folder (hooks, config), the guarded folders, and the
// files the context's guardedProjectFiles name. Names are compared without regard to case: on a
// case-insensitive volume (the macOS default) `.GIT/config` is `.git/config`. ~/.roborepo holds
// the scratch folder, a temporary location, so the temporary-location path leaves it out
// (`managedState: false`).
function guardedWriteTarget(target, home, context, { managedState = true } = {}) {
  const lower = target.toLowerCase()
  const { closed, managed } = guardedFolders(home, context)
  if ([...closed, ...(managedState ? managed : [])].some((dir) => contains(dir.toLowerCase(), lower))) return true
  if (lower.split(path.sep).includes('.git')) return true
  return (context.guardedProjectFiles ?? []).some((pattern) => new RegExp(`(?:^|/)${pattern}$`, 'i').test(target))
}

// Containment for a temporary location, where `*` stands for exactly one folder name: macOS keeps a
// temp folder per user at /private/var/folders/<xx>/<id>/T, beside cache folders that are not
// temporary, so the list names T through two wildcards.
function inLocation(pattern, target) {
  const want = pattern.split(path.sep)
  const have = target.split(path.sep)
  if (have.length < want.length) return false
  return want.every((part, i) => (part === '*' ? have[i] !== '' : part === have[i]))
}

// Containment is a string comparison, so both sides have to describe a path the same way. They do
// not by default: on macOS `os.tmpdir()` yields `/var/folders/...` while git records the resolved
// `/private/var/folders/...` in its worktree pointer files, and `/var` is a symlink to `/private/var`.
// Resolving both sides removes the discrepancy. A path that does not exist yet (the common case for
// a write creating a new file, sometimes with whole new folders) resolves its nearest existing
// ancestor and re-appends the rest.
function realpath(p, links = 0) {
  let dir = p
  const trailing = []
  for (;;) {
    try {
      return path.join(fs.realpathSync(dir), ...trailing)
    } catch {
      // A link to a file that does not exist yet cannot be resolved by the system, but a write
      // through it still lands where it points, so follow it by hand.
      const linked = danglingLinkTarget(dir)
      if (linked && links < 16) return realpath(path.join(linked, ...trailing), links + 1)
      const up = path.dirname(dir)
      if (up === dir) return p // reached the filesystem root without resolving anything
      trailing.unshift(path.basename(dir))
      dir = up
    }
  }
}

// The path the filesystem reaches for `p`, resolved one component at a time the way the OS does:
// a link is followed before any later `..` applies, so `<repo>/link/../x` with `link` pointing
// outside names a file beside the link's target, not `<repo>/x`. path.resolve would drop the
// `link/..` pair first and judge a path the write never reaches. A relative path starts at this
// process's folder.
function physicalPath(p, links = 0) {
  const absolute = path.isAbsolute(p) ? p : `${process.cwd()}${path.sep}${p}`
  const { root } = path.parse(absolute)
  // Only Windows treats a backslash as a separator; elsewhere it is part of a file name.
  const parts = absolute.slice(root.length).split(process.platform === 'win32' ? /[\\/]+/ : /\/+/)
  let current = root
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    if (part === '' || part === '.') continue
    if (part === '..') {
      current = path.dirname(current)
      continue
    }
    const next = path.join(current, part)
    const linked = links < 40 ? rawLinkTarget(next) : null
    if (linked) {
      const rest = parts.slice(i + 1)
      return physicalPath(rest.length ? `${linked}${path.sep}${rest.join(path.sep)}` : linked, links + 1)
    }
    current = next
  }
  return current
}

// The link's own text, joined to its folder without normalizing, so a `..` inside it is applied in
// filesystem order too; null when `file` is not a link.
function rawLinkTarget(file) {
  try {
    if (!fs.lstatSync(file).isSymbolicLink()) return null
    const text = fs.readlinkSync(file)
    return path.isAbsolute(text) ? text : `${path.dirname(file)}${path.sep}${text}`
  } catch {
    return null
  }
}

// Where `file` points when it is a symbolic link, else null.
function danglingLinkTarget(file) {
  try {
    if (!fs.lstatSync(file).isSymbolicLink()) return null
    return path.resolve(path.dirname(file), fs.readlinkSync(file))
  } catch {
    return null
  }
}

function repositoryRoot(start, home) {
  let dir
  try {
    dir = path.resolve(start)
  } catch {
    return null
  }
  for (;;) {
    // `.git` is a directory in a normal checkout and a file in a linked worktree; either marks a
    // root. The root is resolved so it compares correctly against a resolved target.
    // A `.git` in the home folder or above it (a dotfiles repository, a stray `git init`) does not
    // make everything under the home folder one project, so it is no repository here.
    if (fs.existsSync(path.join(dir, '.git'))) {
      const found = realpath(dir)
      return holdsHome(found, home) ? null : found
    }
    const up = path.dirname(dir)
    if (up === dir) return null
    dir = up
  }
}

// The primary checkout behind a root, or null when the root IS the primary checkout.
//
// In a linked worktree `.git` is a FILE reading `gitdir: <path>/.git/worktrees/<name>`. The
// `commondir` file beside that gitdir points back at the primary `.git` (normally `../..`), whose
// parent is the primary checkout. Both are plain file reads — no `git` spawn. Returns null on
// anything unexpected, which falls back to the worktree-only boundary: it prompts more, never less.
function primaryCheckout(root) {
  let pointer
  try {
    const dotGit = path.join(root, '.git')
    if (!fs.statSync(dotGit).isFile()) return null // a normal checkout is already primary
    pointer = fs.readFileSync(dotGit, 'utf8').trim()
  } catch {
    return null
  }
  const match = /^gitdir:\s*(.+)$/.exec(pointer)
  if (!match) return null
  const gitDir = path.resolve(root, match[1].trim())
  try {
    const commonRaw = fs.readFileSync(path.join(gitDir, 'commondir'), 'utf8').trim()
    if (!commonRaw) return null
    // commondir is normally relative to the worktree's gitdir; tolerate an absolute value too.
    const primary = realpath(path.dirname(path.resolve(gitDir, commonRaw)))
    return primary && primary !== root ? primary : null
  } catch {
    return null
  }
}

// Every checkout that counts as "the same project" for a READ: the current root, its primary
// checkout, and every sibling worktree registered under that primary. A worktree reaches its
// primary through the `.git` pointer, and the primary reaches every worktree through
// .git/worktrees/<name>/gitdir. Missing or unreadable entries are skipped rather than fatal.
function repositoryFamily(root) {
  const family = [root]
  const primary = primaryCheckout(root) ?? root
  if (primary !== root) family.push(primary)
  try {
    const worktreesDir = path.join(primary, '.git', 'worktrees')
    for (const name of fs.readdirSync(worktreesDir)) {
      try {
        const gitdirFile = fs.readFileSync(path.join(worktreesDir, name, 'gitdir'), 'utf8').trim()
        if (!gitdirFile) continue
        const sibling = realpath(path.dirname(path.resolve(gitdirFile)))
        if (sibling && !family.includes(sibling)) family.push(sibling)
      } catch {
        continue
      }
    }
  } catch {
    // No worktrees directory, or unreadable: the family is just root plus primary.
  }
  return family
}
