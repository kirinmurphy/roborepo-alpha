import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// The write-scope decision: the platform's `repo-write-boundary` behavior, judged for one file read or
// write. Harness-neutral: a protocol turns its harness's file-tool input into a request
// ({ kind: 'file-read' | 'file-write', filePath, cwd }) and supplies a context ({ appRoot,
// temporaryLocationsFor, managedHomes }), then turns the decision ({ decision, reason }) back into its
// harness's answer. It sees file tools only: a shell command's writes are the sandbox's to bound.
//
// The zone differs by operation, deliberately:
//
//   WRITES  are bounded to the checkout in use. A worktree is its own boundary; writing from a
//           worktree into its primary checkout prompts. That is how one session clobbers another's
//           in-flight work, and it is rare — isolation is the reason to branch in the first place.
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
  const platform = loadPlatform(context.appRoot)
  const isRead = request.kind === 'file-read'
  const target = realpath(path.resolve(request.filePath))
  // cwd is the session's working directory, which may be a subdirectory of the checkout.
  const root = repositoryRoot(request.cwd || process.cwd())

  // The repository check comes FIRST, before the temporary locations. A checkout can live under a
  // temporary path — cloning into /tmp to test something is normal — and when it does, the
  // repository boundary is still the boundary that matters. Testing those first would hand back
  // "allowed" for every path in that clone, including writes into a sibling clone beside it.
  const zone = root ? (isRead ? repositoryFamily(root) : [root]) : []
  const inZone = zone.find((dir) => contains(dir, target))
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
  const insideCheckout = repositoryRoot(path.dirname(target))
  const temporary = temporaryLocations(platform, context.temporaryLocationsFor)
  if (!insideCheckout && temporary.some((dir) => inLocation(realpath(dir), target))) {
    const [gate, scope] = isRead ? ['read-files', 'read-scope'] : ['write-files', 'write-scope']
    if (bucketOf(platform, gate) !== 'allow' || bucketOf(platform, scope) !== 'allow') return DEFER
    return { decision: 'allow', reason: 'Inside a temporary location (manifest temporaryLocations).' }
  }
  // The managed harness homes: correct to write whichever repository is in use, and other hooks
  // already annotate those writes, so prompting as well would be noise. Defer there.
  if (!insideCheckout && (context.managedHomes ?? []).some((dir) => contains(realpath(dir), target))) return DEFER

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

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}

// The outside-the-repo decision is the platform's to set, not this check's to assume: it is the
// bucket on the `repo-write-boundary` behavior, layered with any personal override the same way
// every other permission is. The manifest is found through an explicit REPO_ROOT, then the app root
// the CLI records whenever it installs a hook, then the development installer's install state, then
// the checkout the protocol found from its own location (context.appRoot). An npm install depends on
// the recorded app root. The state root resolves the way the CLI's own does. Returns the manifest
// and the personal overrides layered on it, or null when no manifest can be found: the platform has
// then stated no intent to act on, so the static rules decide, as if this check were not installed.
function loadPlatform(appRoot) {
  const stateDir = process.env.ROBOREPO_STATE_ROOT || path.join(os.homedir(), '.roborepo')
  const candidates = []
  if (process.env.REPO_ROOT) candidates.push(process.env.REPO_ROOT)
  const recorded = readJson(path.join(stateDir, 'app-root.json'), {})
  if (typeof recorded.appRoot === 'string' && recorded.appRoot) candidates.push(recorded.appRoot)
  const state = readJson(path.join(stateDir, 'install-state.json'), {})
  if (typeof state.repo === 'string' && state.repo) candidates.push(state.repo)
  if (typeof appRoot === 'string' && appRoot) candidates.push(appRoot)

  for (const root of candidates) {
    const manifest = readJson(path.join(root, 'manifests', 'inventory', 'agent-permissions.json'), null)
    if (!manifest?.behaviors?.some((b) => b.id === 'repo-write-boundary')) continue
    const overrides = readJson(path.join(stateDir, 'command-overrides.json'), {})
    return { manifest, overrides }
  }
  return null
}

function bucketOf(platform, id) {
  const behavior = platform?.manifest.behaviors.find((b) => b.id === id)
  if (!behavior) return null
  return platform.overrides?.behaviors?.[id] || behavior.bucket
}

// The manifest's temporaryLocations for the harness the protocol names: the one list of folders
// agents use for temporary files, each with a cleanup, so reading and writing there never needs a
// prompt. TMPDIR joins it because it is a system temp folder whose path differs per process (a
// sandbox may point it elsewhere).
function temporaryLocations(platform, harness) {
  const home = os.homedir()
  const expandHome = (p) => (p === '~' ? home : p.startsWith('~/') ? path.join(home, p.slice(2)) : p)
  return [
    os.tmpdir(),
    ...(platform?.manifest.temporaryLocations ?? [])
      .filter((location) => (location.harnesses ?? []).includes(harness))
      .flatMap((location) => location.paths ?? [])
      .map(expandHome),
  ]
}

const contains = (dir, target) => target === dir || target.startsWith(dir + path.sep)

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
function realpath(p) {
  let dir = p
  const trailing = []
  for (;;) {
    try {
      return path.join(fs.realpathSync(dir), ...trailing)
    } catch {
      const up = path.dirname(dir)
      if (up === dir) return p // reached the filesystem root without resolving anything
      trailing.unshift(path.basename(dir))
      dir = up
    }
  }
}

function repositoryRoot(start) {
  let dir
  try {
    dir = path.resolve(start)
  } catch {
    return null
  }
  for (;;) {
    // `.git` is a directory in a normal checkout and a file in a linked worktree; either marks a
    // root. The root is resolved so it compares correctly against a resolved target.
    if (fs.existsSync(path.join(dir, '.git'))) return realpath(dir)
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
