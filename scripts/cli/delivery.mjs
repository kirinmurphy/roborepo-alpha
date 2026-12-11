import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createDeliveryWorktree, fetchTrackingRefs, updatePullRequest } from "../../modules/delivery/operations.mjs";
import { STATE_ROOT } from "./roots.mjs";
import { requestReviews } from "../../modules/delivery/review-requests.mjs";
import { formatUpdateMain, updateMain } from "../../modules/delivery/update-main.mjs";
import { formatPostMerge, postMerge } from "../../modules/delivery/post-merge-commands.mjs";
import { formatWrapUp, wrapUp } from "../../modules/delivery/wrap-up.mjs";

const permissionsManifest = new URL("../../manifests/inventory/agent-permissions.json", import.meta.url);

// Converts a `read-secrets` permission pattern (`~/dir/**` or `//**/name`) to a regular
// expression over a forward-slash absolute path. A leading `/` also matches a Windows drive.
function secretPatternRegExp(pattern, home) {
  const absolute = pattern.startsWith("~/") ? `${home}/${pattern.slice(2)}` : pattern.replace(/^\/\//, "/");
  const source = absolute.split(/(\*\*\/|\*\*|\*)/).map((part) => {
    if (part === "**/") return "(?:.*/)?";
    if (part === "**") return ".*";
    if (part === "*") return "[^/]*";
    return part.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  }).join("");
  const drive = absolute.startsWith("/") ? "(?:[A-Za-z]:)?" : "";
  return new RegExp(`^${drive}${source}$`, process.platform === "linux" ? "" : "i");
}

function isDeniedSecret(resolved) {
  const manifest = JSON.parse(fs.readFileSync(permissionsManifest, "utf8"));
  const patterns = manifest.behaviors.find((behavior) => behavior.id === "read-secrets")?.paths ?? [];
  const slashed = (value) => value.split(path.sep).join("/");
  // `os.homedir()` follows $HOME; the account's own home is checked too, so an overridden $HOME
  // cannot move `~/.ssh/**` away from the real one.
  const homes = [...new Set([os.homedir(), accountHome()].flatMap((home) => [home, realpathOrSelf(home)]).map(slashed))];
  return patterns.some((pattern) => homes.some((home) => secretPatternRegExp(pattern, home).test(slashed(resolved))));
}

// An account with no user-database entry (a container run with an arbitrary UID) makes
// `os.userInfo()` throw; $HOME is then the only home available.
function accountHome() {
  if (process.platform === "win32") return os.homedir();
  try {
    return os.userInfo().homedir;
  } catch {
    return os.homedir();
  }
}

function realpathOrSelf(value) {
  try {
    return fs.realpathSync(value);
  } catch {
    return value;
  }
}

// Fixed system temp locations, never $TMPDIR: an environment variable pointed at a broad
// directory would otherwise widen what `pr-body` may read. macOS per-user temp folders live under
// /var/folders. Windows has no fixed per-user location, so %TEMP% is accepted only when it names an
// AppData\Local\Temp folder; anything else fails closed.
function temporaryRoots() {
  if (process.platform === "win32") {
    const temp = realpathOrSelf(os.tmpdir());
    return /\\AppData\\Local\\Temp$/i.test(temp) ? [temp] : [];
  }
  const candidates = ["/tmp", "/var/tmp", ...(process.platform === "darwin" ? ["/var/folders"] : [])];
  return [...new Set(candidates.filter((root) => fs.existsSync(root)).map((root) => fs.realpathSync(root)))];
}

// The agent scratch store, where the Temporary Files rule sends agents instead of /tmp, so a body
// written there must be accepted. Only the home the account database names counts: $HOME,
// USERPROFILE, and ROBOREPO_STATE_ROOT are environment variables, and like $TMPDIR above they must
// not widen what this command reads. (The denylist reads both homes because there a union only
// refuses more; here it would allow more.) An account with no database entry gets no scratch root.
// A sandboxed shell can write the scratch folder, so one replaced by a link is ignored rather than
// followed.
export function scratchBodyRoots(home = databaseHome()) {
  if (!home) return [];
  const root = path.join(home, ".roborepo", "scratch");
  try {
    if (!fs.lstatSync(root).isDirectory()) return [];
    return [fs.realpathSync(root)];
  } catch {
    return [];
  }
}

// os.userInfo() reads the account database (getpwuid; the profile directory on Windows), never the
// environment.
function databaseHome() {
  try {
    return os.userInfo().homedir || null;
  } catch {
    return null;
  }
}

function bodyRoots() {
  return [...new Set([...temporaryRoots(), ...scratchBodyRoots()])];
}

// Whether `pr-body` would accept a body file under `folder` by location alone (the denylist and
// file checks still apply). `roborepo scratch` uses it to warn when an overridden state root or
// $HOME puts its folder outside these roots; the roots themselves are not widened for it.
export function isBodyLocation(folder, roots = bodyRoots()) {
  const resolved = realpathOrSelf(folder);
  return roots.some((root) => resolved === root || resolved.startsWith(root.endsWith(path.sep) ? root : root + path.sep));
}

const OPEN_FLAGS = fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0) | (fs.constants.O_NOFOLLOW ?? 0);

// Agent permissions allow `delivery pr-body` with any argument, and the command reads the file
// outside the agent's Read tool, so it must enforce what Read would: the body must resolve, after
// symlinks, to a regular file inside a system temp directory or the agent scratch store that the
// `read-secrets` denylist does not name. The file is then opened and its identity rechecked. On Linux the kernel's own path
// for the open descriptor is compared, which closes a path component swapped mid-check. Elsewhere
// Node has no descriptor-path lookup, so a fresh resolution's device and inode are compared, which
// narrows that window but cannot close it against repeated timed swaps. Refusals and read errors
// never print the path.
export function readBodyFile(file, roots = bodyRoots()) {
  let resolved;
  try {
    resolved = fs.realpathSync(file);
  } catch {
    throw new Error("PR body file was not found (path not printed)");
  }
  if (!roots.some((root) => resolved.startsWith(root.endsWith(path.sep) ? root : root + path.sep))) {
    throw new Error(`PR body file must be inside a system temp directory or the scratch folder (${roots.join(" or ") || "none available"})`);
  }
  if (isDeniedSecret(resolved)) throw new Error("PR body file matches the read-secrets credential denylist (path not printed)");
  let fd;
  try {
    fd = fs.openSync(resolved, OPEN_FLAGS);
    const opened = fs.fstatSync(fd);
    if (!opened.isFile()) throw new Error("PR body file must be a regular file");
    const recheck = fs.realpathSync(resolved);
    const current = fs.statSync(recheck);
    const changed = recheck !== resolved || current.dev !== opened.dev || current.ino !== opened.ino
      || (process.platform === "linux" && fs.readlinkSync(`/proc/self/fd/${fd}`) !== resolved);
    if (changed) throw new Error("PR body file changed while it was being checked (path not printed)");
    return fs.readFileSync(fd, "utf8");
  } catch (error) {
    if (!error.code) throw error;
    throw new Error(`PR body file could not be read (${error.code}; path not printed)`);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

const UPDATE_MAIN_USAGE = "Usage: roborepo delivery update-main [<remote>] [--base <branch>] [--json]";

// `--name value` options (each at most once) and `--flag` switches; anything else is positional.
// Throws `usage` for an unknown option, a repeated one, or a value that is missing or looks like an
// option.
function parseOptions(args, { values = [], flags = [] }, usage) {
  const options = {};
  const positional = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (!arg.startsWith("-")) { positional.push(arg); continue; }
    const name = arg.replace(/^--/, "");
    if (!arg.startsWith("--") || name in options) throw new Error(usage);
    if (flags.includes(name)) { options[name] = true; continue; }
    const value = args[index + 1];
    if (!values.includes(name) || value === undefined || value.startsWith("-")) throw new Error(usage);
    options[name] = value;
    index += 1;
  }
  return { options, positional };
}

// Prints one report for every outcome, refusals included, and exits 1 for a refusal or error.
async function updateMainCommand(args) {
  const json = args.includes("--json");
  try {
    const { options, positional } = parseOptions(args, { values: ["base"], flags: ["json"] }, UPDATE_MAIN_USAGE);
    if (positional.length > 1) throw new Error(UPDATE_MAIN_USAGE);
    const report = await updateMain(process.cwd(), positional[0] ?? "origin", { base: options.base ?? null });
    if (json) console.log(JSON.stringify(report, null, 2));
    else if (report.ok) console.log(formatUpdateMain(report));
    else console.error(formatUpdateMain(report));
    if (!report.ok) process.exitCode = 1;
  } catch (error) {
    if (json) console.log(JSON.stringify({ ok: false, status: "error", reason: error.message }, null, 2));
    else console.error(error.message);
    process.exitCode = 1;
  }
}

const WRAP_UP_USAGE = "Usage: roborepo delivery wrap-up [--branch <name> | --plan <id>] [--remote <name>] [--base <branch>] [--dry-run] [--json]";

// Prints one report. Exits 1 when any step refused or failed.
async function wrapUpCommand(args) {
  const json = args.includes("--json");
  try {
    const { options, positional } = parseOptions(args, { values: ["branch", "plan", "remote", "base"], flags: ["json", "dry-run"] }, WRAP_UP_USAGE);
    if (positional.length > 0 || (options.branch && options.plan)) throw new Error(WRAP_UP_USAGE);
    const report = await wrapUp({
      cwd: process.cwd(),
      branch: options.branch ?? null,
      plan: options.plan ?? null,
      remote: options.remote ?? "origin",
      base: options.base ?? null,
      dryRun: Boolean(options["dry-run"]),
    });
    console.log(json ? JSON.stringify(report, null, 2) : formatWrapUp(report));
    if (!report.ok) process.exitCode = 1;
  } catch (error) {
    if (json) console.log(JSON.stringify({ ok: false, status: "error", reason: error.message }, null, 2));
    else console.error(error.message);
    process.exitCode = 1;
  }
}

const POST_MERGE_USAGE = "Usage: roborepo delivery post-merge (--plan <id> | --branch <name>) [--remote <name>] [--base <branch>] [--json]";

// Prints each repo post-merge command to stderr before it runs, then one report. Exits 1 when any
// step refused or failed.
async function postMergeCommand(args) {
  const json = args.includes("--json");
  try {
    const { options, positional } = parseOptions(args, { values: ["branch", "plan", "remote", "base"], flags: ["json"] }, POST_MERGE_USAGE);
    if (positional.length > 0 || Boolean(options.branch) === Boolean(options.plan)) throw new Error(POST_MERGE_USAGE);
    const report = await postMerge({
      cwd: process.cwd(),
      branch: options.branch ?? null,
      plan: options.plan ?? null,
      remote: options.remote ?? "origin",
      base: options.base ?? null,
      deps: { onCommandStart: (command) => console.error(`Running post-merge command "${command.name}": ${command.argv.join(" ")}`) },
    });
    console.log(json ? JSON.stringify(report, null, 2) : formatPostMerge(report));
    if (!report.ok) process.exitCode = 1;
  } catch (error) {
    if (json) console.log(JSON.stringify({ ok: false, status: "error", reason: error.message }, null, 2));
    else console.error(error.message);
    process.exitCode = 1;
  }
}

const WORKTREE_USAGE = "Usage: roborepo delivery worktree <branch> [<remote>] [--json]";

// Prints one report for every outcome, refusals included, and exits 1 for a refusal or error.
async function worktreeCommand(args) {
  const json = args.includes("--json");
  const rest = args.filter((arg) => arg !== "--json");
  try {
    if (rest.length < 1 || rest.length > 2 || rest.some((arg) => arg.startsWith("-"))) throw new Error(WORKTREE_USAGE);
    const report = await createDeliveryWorktree(process.cwd(), rest[0], { remote: rest[1] ?? "origin", stateRoot: STATE_ROOT });
    if (json) console.log(JSON.stringify(report, null, 2));
    else if (report.ok) console.log(`Created worktree ${report.path}\nWorktree name: ${report.name}\nBranch: ${report.branch} from ${report.startPoint}, no upstream`);
    else console.error(`Refused: ${report.reason}`);
    if (!report.ok) process.exitCode = 1;
  } catch (error) {
    if (json) console.log(JSON.stringify({ ok: false, status: "error", reason: error.message }, null, 2));
    else console.error(error.message);
    process.exitCode = 1;
  }
}

export async function deliveryCommand(argv) {
  const [operation, value, ...extra] = argv;
  if (operation === "update-main") return updateMainCommand(argv.slice(1));
  if (operation === "post-merge") return postMergeCommand(argv.slice(1));
  if (operation === "wrap-up") return wrapUpCommand(argv.slice(1));
  if (operation === "worktree") return worktreeCommand(argv.slice(1));
  try {
    const valid = extra.length === 0 && (
      (operation === "fetch" && typeof value === "string")
      || (operation === "pr-body" && typeof value === "string")
      || (operation === "pr-ready" && value === undefined)
      || (operation === "retry-ci" && /^[1-9][0-9]*$/.test(value || "") && Number.isSafeInteger(Number(value)))
      || (operation === "request-review" && value === undefined)
    );
    if (!valid) throw new Error("Usage: roborepo delivery fetch <remote> | post-merge (--plan <id> | --branch <name>) [--remote <name>] [--base <branch>] [--json] | pr-body <body-file> | pr-ready | retry-ci <run-id> | request-review | update-main [<remote>] [--base <branch>] [--json] | worktree <branch> [<remote>] [--json] | wrap-up [--branch <name> | --plan <id>] [--remote <name>] [--base <branch>] [--dry-run] [--json]");
    if (operation === "request-review") {
      // Every outcome, a rate limit or refusal included, exits 0: a review that could not start
      // does not make delivery fail.
      for (const line of await requestReviews(process.cwd())) console.log(line);
      return;
    }
    const body = operation === "pr-body" ? readBodyFile(value) : value;
    const message = operation === "fetch"
      ? await fetchTrackingRefs(process.cwd(), value)
      : await updatePullRequest(process.cwd(), operation, body);
    console.log(message);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
