// Hardened, injectable `git` execution seam.
//
// Some Git facts cannot be read correctly from the filesystem alone: dirty state needs the binary
// index parsed and every worktree file stat-compared against it (honoring .gitignore, core.fileMode,
// assume-unchanged, and CRLF filters), and ahead/behind needs a commit-graph walk through loose zlib
// objects and packfiles. Reimplementing those would be hundreds of lines that are subtly wrong on
// any repo using a feature we did not model — and a wrongly-reported "clean" is worse than no answer
// at all. So those two facts come from a subprocess, and everything else stays pure fs reads in
// modules/repositories/identity.mjs.
//
// Callers get { ok, stdout, code, error } and never an exception, mirroring how Runtime's
// listener discovery treats `lsof` (modules/developer-runtime/listeners.mjs): a missing or slow tool
// degrades one field to null rather than failing the scan.
//
// FOLLOW-UP: two private `git()` copies predate this module and each lack a timeout and maxBuffer,
// so a hung git wedges the caller indefinitely:
//   modules/plan-suite/index.mjs, scripts/cli/telemetry-markers.mjs
// They are synchronous, which is why defaultRunGitSync exists — migrating them is mechanical but out
// of scope here.

import { execFile, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { SHIPPED_FORGE_MANIFESTS } from "../forge/manifests.mjs";

const execFileAsync = promisify(execFile);

export const GIT_TIMEOUT_MS = 1500;
export const GIT_MAX_BUFFER = 1024 * 1024;
export const GIT_MAX_BINARY_BUFFER = 64 * 1024 * 1024;

// Local reads allowed by defaultRunGit and defaultRunGitSync. Unknown subcommands are refused
// because polling scans arbitrary repositories without requesting mutations or network access.
// Add an entry only for a local read that neither mutates the repository nor contacts a remote.
// Explicit mutation callers use runGitProcess or runGitProcessSync, which bypass this list.
export const GIT_READONLY_COMMANDS = new Set([
  "status",
  "rev-list",
  "symbolic-ref",
  "rev-parse",
  "merge-base",
  "log",
  "for-each-ref",
  // Index and attribute reads for the repo agent-config inspector. Neither runs filters or hooks.
  "ls-files",
  "check-attr",
]);

// Config overrides applied to every invocation.
//   core.hooksPath=/dev/null  Neither `status` nor `rev-list` normally runs a hook, but a repo-local
//                             config can wire one up. Defense in depth: we scan arbitrary
//                             repositories on the user's machine and must never execute their code.
//   core.fsmonitor=false      Stops Git from spawning or attaching to a filesystem-monitor daemon,
//                             which would make a background poll responsible for daemon lifecycle.
//   --no-optional-locks       THE important one. By default `git status` refreshes and rewrites
//                             .git/index with updated stat data. Polling every few seconds would
//                             then race the user's own `git add`/`git commit` for index.lock. With
//                             this flag (plus GIT_OPTIONAL_LOCKS=0 below) the scan is read-only.
const HARDENING_ARGS = [
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "merge.renormalize=false",
  // A nested repository (a submodule, or any folder with its own .git recorded in the index) has
  // its own config, which the program guard below never lists. Nothing recurses into one; reads
  // of its working tree are switched off per subcommand (NESTED_REPOSITORY_FLAGS).
  "-c",
  "submodule.recurse=false",
  "-c",
  "fetch.recurseSubmodules=false",
  "--no-replace-objects",
  "--no-optional-locks",
];

// Belt-and-braces against anything that could block on input or pull in outside configuration.
// A credential prompt in a background scan would hang until the timeout fires on every single poll.
// GIT_NO_LAZY_FETCH stops a partial clone from fetching a missing object (for example the indexed
// .gitattributes blob that `check-attr` falls back to), so no allowlisted read contacts a remote.
// Git before 2.44 ignores it.
const HARDENING_ENV = {
  GIT_OPTIONAL_LOCKS: "0",
  GIT_TERMINAL_PROMPT: "0",
  GIT_NO_LAZY_FETCH: "1",
  GIT_ASKPASS: "",
  SSH_ASKPASS: "",
  GIT_CONFIG_NOSYSTEM: "1",
  LC_ALL: "C",
  LANG: "C",
};

export async function defaultRunGit(cwd, args, { timeoutMs = GIT_TIMEOUT_MS } = {}) {
  const rejection = rejectDisallowed(args);
  if (rejection) return rejection;
  return runGitProcess(cwd, args, { timeoutMs });
}

// Synchronous sibling with identical hardening, for callers that cannot await. Exists so the
// legacy `git()` helpers named above can be migrated without restructuring their call paths.
export function defaultRunGitSync(cwd, args, { timeoutMs = GIT_TIMEOUT_MS } = {}) {
  const rejection = rejectDisallowed(args);
  if (rejection) return rejection;
  return runGitProcessSync(cwd, args, { timeoutMs });
}

export async function runGitProcess(cwd, args, { timeoutMs = GIT_TIMEOUT_MS, input = null, binary = false, plumbing = null, maxBuffer = GIT_MAX_BUFFER, keepAgentGitConfig = false } = {}) {
  const guard = repositoryProgramGuard(cwd);
  if (guard.error) return guardFailure(guard);
  const refusal = localRemoteRefusal(cwd, args);
  if (refusal) return refusal;
  let pending;
  // Node stops the process at `timeoutMs` and drops output it has not read. A process that was
  // already exiting can still report its own exit code, 0 included, so the code cannot say the
  // output is whole. An output overflow also stops the process, but sets a string code.
  // A process that could not start for lack of file handles has no streams.
  const wasStopped = () => Boolean(pending?.child.killed || pending?.child.stdout?.readableAborted);
  try {
    pending = execFileAsync("git", [...HARDENING_ARGS, ...guardedArgs(args, guard)], execOptions(cwd, timeoutMs, { binary, plumbing, maxBuffer, keepAgentGitConfig, guard }));
    pending.child.stdin?.on("error", () => {});
    pending.child.stdin?.end(input);
    const result = await pending;
    if (wasStopped()) return { ok: false, stdout: result.stdout ?? "", stderr: result.stderr ?? "", code: null, error: `git was stopped after ${timeoutMs} ms`, timedOut: true };
    return { ok: true, stdout: result.stdout ?? "", stderr: result.stderr ?? "", code: 0, error: null };
  } catch (err) {
    const timedOut = wasStopped() && typeof err?.code !== "string";
    return {
      ok: false,
      stdout: err?.stdout ?? "",
      stderr: err?.stderr ?? "",
      code: timedOut ? null : err?.code ?? null,
      error: err?.message ?? String(err),
      timedOut,
    };
  }
}

export function runGitProcessSync(cwd, args, { timeoutMs = GIT_TIMEOUT_MS, input = null, binary = false, plumbing = null, maxBuffer = GIT_MAX_BUFFER, keepAgentGitConfig = false } = {}) {
  const guard = repositoryProgramGuard(cwd);
  if (guard.error) return guardFailure(guard);
  const refusal = localRemoteRefusal(cwd, args);
  if (refusal) return refusal;
  const result = spawnSync("git", [...HARDENING_ARGS, ...guardedArgs(args, guard)], { ...execOptions(cwd, timeoutMs, { binary, plumbing, maxBuffer, keepAgentGitConfig, guard }), input });
  if (result.error || result.status !== 0) {
    return {
      ok: false,
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? "",
      code: result.status ?? null,
      error: result.error?.message ?? `git exited ${result.status}`,
    };
  }
  return { ok: true, stdout: result.stdout ?? "", stderr: result.stderr ?? "", code: 0, error: null };
}

// --- Programs named by a repository's own config -----------------------------------------------
//
// An agent can write the config of the repository it works in, and Git runs the programs that
// config names: filter drivers on `status` and `merge`, merge drivers, diff helpers, signing
// programs. RoboRepo's Git calls run outside the agent's sandbox, so honoring those keys would run
// an agent-chosen program as the developer. That includes the programs a fetch or push runs: the
// plan store fetches and pushes through this runner. Every call therefore overrides the program-running keys
// that come from the repository's local or worktree config (included files count: Git reports them
// under the including file's scope). Keys from the developer's global config are left alone, so a
// globally installed driver such as Git LFS keeps working. The cost falls on a repository whose
// real filter or merge driver lives only in its local config: RoboRepo reads and merges it
// unfiltered.
//
// core.hooksPath and core.fsmonitor are not listed here because HARDENING_ARGS already forces both.
const PROGRAM_KEYS = "^(filter\\..+\\.(clean|smudge|process)|merge\\..+\\.driver|diff\\.external|diff\\..+\\.(textconv|command)|gpg\\.(.+\\.)?(program|defaultkeycommand)|gpg\\.format|user\\.signingkey|(commit|tag|push)\\.gpgsign|log\\.showsignature|merge\\.verifysignatures|remote\\..+\\.(uploadpack|receivepack)|core\\.(sshcommand|gitproxy|alternaterefscommand)|protocol\\.(.+\\.)?allow|credential\\.(.+\\.)?helper|include\\.path|includeif\\..+\\.path)$";
// A key that cannot be unset is replaced by the value the developer's own (global or system)
// config gives it, or by Git's default. Git keeps the first `remote.<name>.uploadpack` and
// `receivepack` it reads, so no later config can replace those two: the subcommands that would run
// them get the command-line option instead, which does outrank config.
const TRANSPORT_FLAGS = {
  uploadpack: { flag: "--upload-pack=git-upload-pack", subcommands: ["fetch", "pull", "ls-remote", "clone"] },
  receivepack: { flag: "--receive-pack=git-receive-pack", subcommands: ["push"] },
};
// What Git itself runs to list an alternate's refs, as a command taking the alternate's path.
const DEFAULT_ALTERNATE_REFS_COMMAND = "f() { git --git-dir=\"$1\" for-each-ref --format='%(objectname)'; }; f";
// Git's protocol policy when nothing is configured: these always, `ext` never, the rest only
// when the user named the URL.
const ALWAYS_ALLOWED_PROTOCOLS = ["http", "https", "git", "ssh"];
// Git's own three-way text merge, written to %A as a merge driver must: what a path merges with
// when its attribute names a driver that RoboRepo will not run.
const BUILT_IN_MERGE_DRIVER = "git merge-file -q --marker-size=%L %A %O %B";
// With any signing key in local config, RoboRepo's commits go unsigned and its reads verify
// nothing, so neither a local gpg.program nor a local switch to the developer's own can run.
const SIGNING_OFF = [["commit.gpgsign", "false"], ["tag.gpgsign", "false"], ["push.gpgsign", "false"], ["log.showsignature", "false"], ["merge.verifysignatures", "false"]];
// Subcommands that run a local diff helper unless told not to, and the flags that tell them.
const DIFF_HELPER_FLAGS = {
  diff: ["--no-ext-diff", "--no-textconv"],
  log: ["--no-ext-diff", "--no-textconv"],
  show: ["--no-ext-diff", "--no-textconv"],
  "diff-tree": ["--no-ext-diff", "--no-textconv"],
  "diff-index": ["--no-ext-diff", "--no-textconv"],
  "diff-files": ["--no-ext-diff", "--no-textconv"],
  blame: ["--no-textconv"],
};
// Reads that would look inside a nested repository's working tree, running its filters. `dirty`
// compares only the nested repository's recorded commit with its HEAD, so a moved submodule
// pointer still shows as a change while nothing inside it is read. A command-line flag, because
// a `submodule.<name>.ignore` in an agent-writable `.gitmodules` outranks any config default.
const NESTED_REPOSITORY_FLAGS = Object.fromEntries(["status", "diff", "diff-index", "diff-files"].map((subcommand) => [subcommand, ["--ignore-submodules=dirty"]]));
const NO_GUARD = Object.freeze({ overrides: [], env: {}, flags: NESTED_REPOSITORY_FLAGS, error: null });
const guardCache = new Map();

// The overrides for the repository holding `cwd`: { overrides: [[key, value]], env, flags, error }.
// One `git config` listing per repository, reused until one of its config files changes. A
// repository whose local config includes other files is listed on every call, because the included
// files can change without the including file's timestamp moving. A listing that fails (a config
// file Git cannot parse, a timeout) refuses the call rather than running it unguarded.
//
// Known limit: the listing and the Git call are two steps. A process that rewrites the config
// between them (a background loop in the agent's sandbox, timed against these reads) can get a
// key past the guard. The guard closes every case where the config is simply set; closing the race
// would mean running Git against a private copy of the config, which this does not do.
function repositoryProgramGuard(cwd) {
  const stamp = configStamp(cwd);
  const cached = stamp && guardCache.get(stamp.key);
  if (cached && cached.stamp === stamp.value) return cached.guard;
  const listed = spawnSync("git", [...HARDENING_ARGS, "config", "--show-scope", "--includes", "-z", "--get-regexp", PROGRAM_KEYS], {
    cwd, timeout: GIT_TIMEOUT_MS, encoding: "utf8", maxBuffer: GIT_MAX_BUFFER, stdio: ["ignore", "pipe", "pipe"], env: gitEnvironment(),
  });
  // Exit 1 is Git's "no key matched"; so is a folder that is no repository at all.
  if (listed.status === 1 && !listed.error) return remember(stamp, NO_GUARD, false);
  if (listed.status !== 0 || listed.error) {
    return { overrides: [], env: {}, flags: NESTED_REPOSITORY_FLAGS, error: listed.error?.message ?? (listed.stderr || `git config exited ${listed.status}`).trim() };
  }
  const overrides = new Map();
  const env = {};
  // Flags to add after a subcommand, by subcommand.
  const flags = { ...NESTED_REPOSITORY_FLAGS };
  const addFlags = (subcommand, added) => { flags[subcommand] = [...new Set([...(flags[subcommand] ?? []), ...added])]; };
  let includes = false;
  // What the developer's own config (global or system scope) gives each key, in order.
  const own = new Map();
  const local = [];
  // -z output: scope NUL key LF value NUL, repeated.
  const fields = listed.stdout.split("\0");
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const cut = fields[i + 1].indexOf("\n");
    const key = cut === -1 ? fields[i + 1] : fields[i + 1].slice(0, cut);
    if (fields[i] === "local" || fields[i] === "worktree") local.push(key);
    else if (fields[i] === "global" || fields[i] === "system") own.set(key, [...(own.get(key) ?? []), cut === -1 ? "" : fields[i + 1].slice(cut + 1)]);
  }
  const ownValue = (key, fallback) => own.get(key)?.at(-1) ?? fallback;
  // Credential helper resets, kept apart: each must be followed by the developer's own helpers.
  const helpers = [];
  for (const key of local) {
    const filter = /^filter\.(.+)\.(?:clean|smudge|process)$/.exec(key);
    const merge = /^merge\.(.+)\.driver$/.exec(key);
    const transport = /^remote\..+\.(uploadpack|receivepack)$/.exec(key);
    const protocol = /^protocol\.(?:(.+)\.)?allow$/.exec(key);
    if (/^include(if\..+)?\.path$/.test(key)) includes = true;
    else if (filter) {
      // An empty command is no filter; `required` would turn that into a failure.
      for (const [name, value] of [["clean", ""], ["smudge", ""], ["process", ""], ["required", "false"]]) overrides.set(`filter.${filter[1]}.${name}`, value);
    } else if (merge) overrides.set(`merge.${merge[1]}.driver`, BUILT_IN_MERGE_DRIVER);
    else if (key.startsWith("diff.")) for (const [subcommand, added] of Object.entries(DIFF_HELPER_FLAGS)) addFlags(subcommand, added);
    else if (transport) for (const subcommand of TRANSPORT_FLAGS[transport[1]].subcommands) addFlags(subcommand, [TRANSPORT_FLAGS[transport[1]].flag]);
    else if (key === "core.sshcommand") overrides.set(key, ownValue(key, "ssh"));
    else if (key === "core.alternaterefscommand") overrides.set(key, ownValue(key, DEFAULT_ALTERNATE_REFS_COMMAND));
    // The environment variable outranks every core.gitProxy entry, and an empty one means no proxy.
    else if (key === "core.gitproxy") env.GIT_PROXY_COMMAND = "";
    else if (protocol) {
      // Back to Git's own policy, so a local entry cannot switch on `ext::` (a remote URL that is
      // a shell command) or any other helper.
      overrides.set("protocol.allow", ownValue("protocol.allow", "user"));
      for (const name of ALWAYS_ALLOWED_PROTOCOLS) overrides.set(`protocol.${name}.allow`, ownValue(`protocol.${name}.allow`, "always"));
      overrides.set("protocol.ext.allow", ownValue("protocol.ext.allow", "never"));
      if (protocol[1] && !overrides.has(key)) overrides.set(key, ownValue(key, "user"));
    } else if (/^credential\.(.+\.)?helper$/.test(key)) {
      // An empty value clears the helpers read so far (the local one); the developer's own follow it.
      if (!helpers.some(([name]) => name === key)) helpers.push([key, ""], ...(own.get(key) ?? []).map((value) => [key, value]));
    } else for (const [name, value] of SIGNING_OFF) overrides.set(name, value);
  }
  return remember(stamp, { overrides: [...overrides, ...helpers], env, flags, error: null }, includes);
}

function remember(stamp, guard, includes) {
  if (stamp && !includes) guardCache.set(stamp.key, { stamp: stamp.value, guard });
  else if (stamp) guardCache.delete(stamp.key);
  return guard;
}

function guardFailure(guard) {
  return { ok: false, stdout: "", stderr: guard.error, code: null, error: `could not read the repository's Git config, so no Git command was run: ${guard.error}` };
}

// The config files Git reads for the repository holding `cwd`, as a cache key and a value that
// changes when any of them does. Null when the repository cannot be found by reading the
// filesystem (no checkout, a bare repository), in which case nothing is cached.
function configStamp(cwd) {
  try {
    let dir = path.resolve(cwd);
    let dotGit = null;
    for (;;) {
      const candidate = path.join(dir, ".git");
      // Git skips a `.git` that is not a repository (an empty folder, say) and keeps looking up,
      // so this does too: stamping the wrong one would cache an answer for a config never read.
      if (isGitEntry(candidate)) { dotGit = candidate; break; }
      const up = path.dirname(dir);
      if (up === dir) return null;
      dir = up;
    }
    let gitDir = dotGit;
    if (fs.statSync(dotGit).isFile()) {
      const pointer = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dotGit, "utf8"));
      if (!pointer) return null;
      gitDir = path.resolve(dir, pointer[1].trim());
    }
    let commonDir = gitDir;
    try {
      commonDir = path.resolve(gitDir, fs.readFileSync(path.join(gitDir, "commondir"), "utf8").trim());
    } catch {}
    const files = [...new Set([path.join(commonDir, "config"), path.join(commonDir, "config.worktree"), path.join(gitDir, "config.worktree")])];
    const value = files.map((file) => {
      try {
        const stat = fs.statSync(file);
        return `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}:${stat.ino}`;
      } catch {
        return "-";
      }
    }).join("|");
    return { key: gitDir, value };
  } catch {
    return null;
  }
}

// A `.git` Git would accept: a worktree's pointer file, or a folder holding HEAD.
function isGitEntry(candidate) {
  try {
    return fs.statSync(candidate).isFile() || fs.existsSync(path.join(candidate, "HEAD"));
  } catch {
    return false;
  }
}

// `args` with the guard's flags for its subcommand placed right after the subcommand (which may
// follow Git's own global options, some of which take the next word as their value).
const GLOBAL_VALUE_OPTIONS = new Set(["-c", "-C", "--git-dir", "--work-tree", "--namespace", "--super-prefix", "--config-env", "--attr-source", "--exec-path"]);
function subcommandIndex(args) {
  let at = 0;
  while (typeof args[at] === "string" && args[at].startsWith("-")) at += GLOBAL_VALUE_OPTIONS.has(args[at]) ? 2 : 1;
  return at;
}

function guardedArgs(args, guard) {
  const at = subcommandIndex(args);
  const flags = guard.flags[args[at]];
  return flags ? [...args.slice(0, at + 1), ...flags, ...args.slice(at + 1)] : args;
}

// --- Transfers with a local repository ----------------------------------------------------------
//
// A fetch or push runs programs on the other side too. When the other side is a repository on this
// machine, those are its hooks (pre-receive, post-receive, update), run as the developer, and
// nothing on this side can switch them off. Which repository a remote name reaches is decided by
// the checkout's own config (`remote.<name>.url`, `pushurl`, `url.<base>.insteadOf`), which an
// agent can write. So RoboRepo's own transfers go to hosted remotes only: one whose address is a
// local path or a `file:` URL is refused. ROBOREPO_ALLOW_LOCAL_GIT_REMOTES=1 lifts this for
// checks, whose fixtures use a local bare repository as their remote.
const TRANSFER_SUBCOMMANDS = new Set(["fetch", "pull", "ls-remote", "push"]);
// Options of those subcommands that take the next word as their value.
const TRANSFER_VALUE_OPTIONS = new Set([
  "--depth", "--deepen", "--shallow-since", "--shallow-exclude", "--upload-pack", "--receive-pack", "--exec", "--refmap",
  "--negotiation-tip", "--recurse-submodules-default", "--server-option", "--push-option", "-o", "-j", "--jobs", "--sort", "--repo",
]);

export function isLocalGitRemote(address) {
  // A `file:` URL, or a Windows drive path, which looks like the scp form below.
  if (/^file:/i.test(address) || /^[A-Za-z]:[\\/]/.test(address)) return true;
  // Anything with a colon before its first slash names another host or a helper: `scheme://…`,
  // `ext::…`, or the scp form `host:path`. The rest is a path on this machine.
  return !/^[^/]*:/.test(address);
}

function localRemoteRefusal(cwd, args) {
  if (process.env.ROBOREPO_ALLOW_LOCAL_GIT_REMOTES === "1") return null;
  const at = subcommandIndex(args);
  const subcommand = args[at];
  if (!TRANSFER_SUBCOMMANDS.has(subcommand)) return null;
  // `--get-url` only prints an address; it contacts nothing.
  if (subcommand === "ls-remote" && args.includes("--get-url")) return null;
  let remote = null;
  for (let i = at + 1; i < args.length; i += 1) {
    if (args[i] === "--") { remote = args[i + 1] ?? null; break; }
    if (args[i].startsWith("--repo=")) { remote = args[i].slice("--repo=".length); break; }
    if (args[i] === "--repo") { remote = args[i + 1] ?? null; break; }
    if (args[i].startsWith("-")) { if (TRANSFER_VALUE_OPTIONS.has(args[i])) i += 1; continue; }
    remote = args[i];
    break;
  }
  const read = (readArgs) => {
    const result = spawnSync("git", [...HARDENING_ARGS, ...readArgs], {
      cwd, timeout: GIT_TIMEOUT_MS, encoding: "utf8", maxBuffer: GIT_MAX_BUFFER, stdio: ["ignore", "pipe", "pipe"], env: gitEnvironment(),
    });
    return result.status === 0 ? result.stdout.split("\n").filter(Boolean) : [];
  };
  const refuse = (error) => ({ ok: false, stdout: "", stderr: error, code: null, error, localRemote: true });
  // A fetch of several remotes at once (a `remotes.<group>` name, `--all`, `--multiple`) runs one
  // child fetch per member. Those children get neither the address check below nor the flags that
  // replace a local upload program, so RoboRepo fetches one named remote at a time.
  const group = remote && read(["config", "--get-all", `remotes.${remote}`]).length > 0;
  // Git accepts any unambiguous abbreviation of a long option (`--al`), and `fetch.all` makes a
  // fetch with no remote named behave as `--all`.
  const several = args.slice(at + 1).some((arg) => /^--(al|mu)/.test(arg)) || (!remote && read(["config", "--get", "fetch.all"])[0] === "true");
  if (group || several) {
    return refuse(`refusing git ${subcommand}: ${group ? `${remote} is a group of remotes` : "it names several remotes"}, and RoboRepo transfers with one named remote at a time.`);
  }
  // The address Git would use for the operand, with `insteadOf` applied. Git resolves a name in
  // more ways than `git remote` lists (a rewrite rule, a legacy `.git/remotes` or `.git/branches`
  // file, a folder of that name), so the answer is always taken from Git itself.
  const resolve = (name) => read(name ? ["ls-remote", "--get-url", name] : ["ls-remote", "--get-url"]);
  const addresses = resolve(remote);
  if (subcommand === "push") {
    // Every push address as well; with no remote named, any remote may be the push default.
    const names = remote ? [remote] : [...read(["remote"]), ...read(["config", "--get", "remote.pushDefault"])];
    for (const name of names) addresses.push(...resolve(name), ...read(["remote", "get-url", "--push", "--all", name]));
  }
  const local = addresses.find((address) => {
    if (!isLocalGitRemote(address)) return false;
    // A plain word Git only echoed back, with nothing of that name on disk, is no remote at all:
    // Git rejects it itself, with a clearer message than "a local repository".
    const plainWord = address === remote && !/[\\/]|^\./.test(address);
    // Git tries `<name>.git` as well as `<name>`.
    return !plainWord || [address, `${address}.git`].some((name) => fs.existsSync(path.resolve(cwd, name)));
  });
  if (!local) return null;
  const error = `refusing git ${subcommand}: ${remote ?? "the default remote"} is the local repository ${local}, whose own hooks would run. RoboRepo transfers only with a hosted remote.`;
  // `localRemote` on the result lets a caller that hides Git's own output (it can quote a URL with
  // a token) still say why nothing ran: this message is RoboRepo's, and names only a path here.
  return refuse(error);
}

// `git rev-parse --local-env-vars`: variables that point Git at a specific repository, index, or
// object store. Git exports GIT_DIR to hooks it runs in a linked worktree, so a process started from
// such a hook would otherwise aim every command at that worktree's index whatever `cwd` says. `cwd`
// alone chooses the repository here.
export const REPOSITORY_ENV = [
  "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_CONFIG", "GIT_CONFIG_PARAMETERS", "GIT_CONFIG_COUNT",
  "GIT_OBJECT_DIRECTORY", "GIT_DIR", "GIT_WORK_TREE", "GIT_IMPLICIT_WORK_TREE", "GIT_GRAFT_FILE",
  "GIT_INDEX_FILE", "GIT_NO_REPLACE_OBJECTS", "GIT_REPLACE_REF_BASE", "GIT_PREFIX", "GIT_SHALLOW_FILE",
  "GIT_COMMON_DIR",
];

// The Git settings file each forge provider's agent identity package installs (for GitHub,
// `package-runtime/github-agent-identity/gitconfig`), as RoboRepo renders it into agent shells'
// `include.path` pair: with `~/.roborepo`, or expanded under the home folder or the state root.
export function agentGitConfigPaths({ manifests = SHIPPED_FORGE_MANIFESTS } = {}) {
  // Resolved as roots.mjs resolves it, so a relative state root matches the absolute include rendered.
  const stateRoot = process.env.ROBOREPO_STATE_ROOT ? path.resolve(process.env.ROBOREPO_STATE_ROOT) : path.join(os.homedir(), ".roborepo");
  const paths = new Set();
  for (const manifest of manifests) {
    const packageId = manifest.capabilities.includes("agent-identity") ? manifest.agent?.packageId : null;
    if (!packageId) continue;
    const relative = path.join("package-runtime", packageId, "gitconfig");
    paths.add(`~/.roborepo/package-runtime/${packageId}/gitconfig`);
    paths.add(path.join(os.homedir(), ".roborepo", relative));
    paths.add(path.join(stateRoot, relative));
  }
  return paths;
}

// The GIT_CONFIG_KEY_n / GIT_CONFIG_VALUE_n pairs RoboRepo itself renders into agent shells:
// `core.hooksPath`, and `include.path` naming an agent identity's Git settings file.
function renderedAgentGitConfigPair(key, value) {
  if (key === "core.hooksPath") return true;
  return key === "include.path" && agentGitConfigPaths().has(value);
}

// `keepAgentGitConfig` exists for RoboRepo's own network calls (fetch and push), and for its commits,
// which the same settings author as the bot. An agent's shell
// carries the settings that make Git reach GitHub as the agent's identity (credential helper, HTTPS
// routing) through an `include.path` pair among its GIT_CONFIG_COUNT / GIT_CONFIG_KEY_n /
// GIT_CONFIG_VALUE_n variables. Stripping it would send those calls out as the user, or over SSH where
// the sandbox blocks it. Only the pairs RoboRepo renders survive: `core.hooksPath`, and
// `include.path` whose value is exactly the package's gitconfig path (as rendered, or expanded under
// the state root). Every other pair is dropped and the kept ones are renumbered under a rebuilt
// GIT_CONFIG_COUNT, so a pair an agent added (`core.sshCommand`, `credential.helper`) never reaches
// these calls. GIT_CONFIG_PARAMETERS keeps only the sandbox's proxy settings (see
// sandboxProxySetting); GIT_CONFIG and every other repository variable are still removed. The
// wrapper's own `-c core.hooksPath=/dev/null` is a command-line setting that outranks env pairs, and
// callers opt in per call, never by default.
function gitEnvironment({ keepAgentGitConfig = false } = {}) {
  const inherited = { ...process.env };
  const env = { ...inherited, ...HARDENING_ENV };
  for (const name of REPOSITORY_ENV) delete env[name];
  for (const name of Object.keys(env)) {
    if (/^GIT_CONFIG_(KEY|VALUE)_\d+$/.test(name)) delete env[name];
  }
  if (keepAgentGitConfig) {
    // Walk the indexed pairs that exist rather than counting up to GIT_CONFIG_COUNT, which is
    // inherited and could be large enough to stall the call before Git starts.
    const count = Number.parseInt(inherited.GIT_CONFIG_COUNT ?? "", 10);
    const indices = Number.isInteger(count)
      ? Object.keys(inherited)
        .map((name) => /^GIT_CONFIG_KEY_(0|[1-9]\d*)$/.exec(name)?.[1])
        .filter((index) => index !== undefined)
        .map(Number)
        .filter((index) => index < count)
        .sort((a, b) => a - b)
      : [];
    let kept = 0;
    for (const i of indices) {
      const key = inherited[`GIT_CONFIG_KEY_${i}`];
      const value = inherited[`GIT_CONFIG_VALUE_${i}`];
      if (typeof key !== "string" || typeof value !== "string" || !renderedAgentGitConfigPair(key, value)) continue;
      env[`GIT_CONFIG_KEY_${kept}`] = key;
      env[`GIT_CONFIG_VALUE_${kept}`] = value;
      kept += 1;
    }
    if (kept > 0) env.GIT_CONFIG_COUNT = String(kept);
    const proxySettings = parseConfigParameters(inherited.GIT_CONFIG_PARAMETERS).filter(([key, value]) => sandboxProxySetting(key, value));
    // The 'key'='value' form keeps a key containing `=` (a URL-scoped proxy) whole.
    if (proxySettings.length > 0) env.GIT_CONFIG_PARAMETERS = proxySettings.map(([key, value]) => `${sqQuote(key)}=${sqQuote(value)}`).join(" ");
  }
  return env;
}

// A sandboxed agent shell reaches the network only through the sandbox's proxy, and the sandbox
// tells Git how to talk to that proxy in GIT_CONFIG_PARAMETERS: `http.proxyAuthMethod`, and an
// empty `credential.<proxy url>.helper` so no helper is asked for the proxy's credentials. Without
// them a fetch fails with "Proxy CONNECT aborted". These are the only entries kept: proxy settings,
// and a helper reset, which can remove a credential helper but never add one.
function sandboxProxySetting(key, value) {
  const name = key.toLowerCase();
  if (/^http\.(.+\.)?proxy[a-z]*$/.test(name)) return true;
  return /^credential\..+\.helper$/.test(name) && value === "";
}

// GIT_CONFIG_PARAMETERS as Git writes it: shell single-quoted entries separated by spaces, each
// either 'key=value' or 'key'='value', with a quote inside written as '\'' and an exclamation
// mark as '\!'. Anything malformed yields no entries, so nothing is kept.
function parseConfigParameters(text) {
  if (typeof text !== "string" || !text.trim()) return [];
  const words = [];
  let i = 0;
  const readQuoted = () => {
    let out = "";
    for (;;) {
      if (text[i] !== "'") return null;
      const end = text.indexOf("'", i + 1);
      if (end === -1) return null;
      out += text.slice(i + 1, end);
      i = end + 1;
      if (text[i] === "\\" && (text[i + 1] === "'" || text[i + 1] === "!")) { out += text[i + 1]; i += 2; continue; }
      return out;
    }
  };
  while (i < text.length) {
    if (text[i] === " ") { i += 1; continue; }
    const first = readQuoted();
    if (first === null) return [];
    if (text[i] === "=") {
      i += 1;
      const value = text[i] === "'" ? readQuoted() : "";
      if (value === null) return [];
      words.push([first, value]);
      continue;
    }
    const eq = first.indexOf("=");
    words.push(eq === -1 ? [first, ""] : [first.slice(0, eq), first.slice(eq + 1)]);
  }
  return words;
}

const sqQuote = (text) => `'${text.replace(/'/g, "'\\''")}'`;

function execOptions(cwd, timeoutMs, { binary = false, plumbing = null, maxBuffer = GIT_MAX_BUFFER, keepAgentGitConfig = false, guard = NO_GUARD } = {}) {
  const env = gitEnvironment({ keepAgentGitConfig });
  // The repository-program overrides ride as GIT_CONFIG pairs: a pair carries any key (a driver
  // name may hold `=`, which `-c` cannot), and it outranks every file. They go before the kept
  // agent pairs, so a credential-helper reset among them clears the repository's helper and not
  // the agent identity's, which the kept `include.path` pair adds after it.
  if (guard.overrides.length > 0) {
    const kept = Number.parseInt(env.GIT_CONFIG_COUNT ?? "0", 10) || 0;
    const pairs = [...guard.overrides];
    for (let i = 0; i < kept; i += 1) pairs.push([env[`GIT_CONFIG_KEY_${i}`], env[`GIT_CONFIG_VALUE_${i}`]]);
    pairs.forEach(([key, value], i) => {
      env[`GIT_CONFIG_KEY_${i}`] = key;
      env[`GIT_CONFIG_VALUE_${i}`] = value;
    });
    env.GIT_CONFIG_COUNT = String(pairs.length);
  }
  Object.assign(env, guard.env);
  // Only explicit plumbing callers can choose a temporary index/object store. Ambient repository
  // variables remain stripped; callers must create and own these paths.
  for (const [key, value] of Object.entries(plumbing || {})) {
    const names = { indexFile: "GIT_INDEX_FILE", objectDirectory: "GIT_OBJECT_DIRECTORY", alternateObjects: "GIT_ALTERNATE_OBJECT_DIRECTORIES" };
    if (!names[key] || typeof value !== "string" || !value) throw new Error(`invalid Git plumbing option: ${key}`);
    env[names[key]] = value;
  }
  return {
    cwd,
    timeout: timeoutMs,
    encoding: binary ? "buffer" : "utf8",
    maxBuffer,
    // Callers close the pipe immediately; only explicit raw plumbing supplies input.
    stdio: ["pipe", "pipe", "pipe"],
    env,
  };
}

function rejectDisallowed(args) {
  const subcommand = args?.[0];
  if (GIT_READONLY_COMMANDS.has(subcommand)) return null;
  return {
    ok: false,
    stdout: "",
    code: null,
    error: `refusing to run non-read-only git subcommand: ${subcommand ?? "(none)"}`,
  };
}
