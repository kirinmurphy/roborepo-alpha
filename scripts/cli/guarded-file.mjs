// Guarded reads of files that agents pass to commands running outside the shell sandbox, the folders
// those reads accept, and guarded writes of a new file into one of them.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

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

// Whether the read-secrets credential denylist names this resolved path.
export function isDeniedSecret(resolved) {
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
// directory would otherwise widen what `pr-body` reads. macOS per-user temp folders live under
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
// written there must be accepted; `case-study save` reads drafts from here alone. Only the home the account database names counts: $HOME,
// USERPROFILE, and ROBOREPO_STATE_ROOT are environment variables, and like $TMPDIR above they must
// not widen what these commands read. (The denylist reads both homes because there a union only
// refuses more; here it would allow more.) An account with no database entry gets no scratch root.
// A sandboxed shell can write the scratch folder, so one replaced by a link is ignored rather than
// followed.
export function scratchRoots(home = databaseHome()) {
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
export function databaseHome() {
  try {
    return os.userInfo().homedir || null;
  } catch {
    return null;
  }
}

// The folders a PR body or commit message file may come from: system temp folders and the scratch folder.
export function bodyRoots() {
  return [...new Set([...temporaryRoots(), ...scratchRoots()])];
}

// Whether `pr-body` would accept a body file under `folder` by location alone (the denylist and
// file checks still apply). `roborepo scratch` uses it to warn when an overridden state root or
// $HOME puts its folder outside these roots; the roots themselves are not widened for it.
export function isBodyLocation(folder, roots = bodyRoots()) {
  const resolved = realpathOrSelf(folder);
  return roots.some((root) => resolved === root || resolved.startsWith(root.endsWith(path.sep) ? root : root + path.sep));
}

const OPEN_FLAGS = fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0) | (fs.constants.O_NOFOLLOW ?? 0);

// Reads a file an agent names to a command that runs outside its sandbox without a prompt, so the
// read must enforce what the agent's Read tool would: the file must resolve, after symlinks, to a
// regular file inside `roots` that the `read-secrets` denylist does not name. The file is then opened
// and its identity rechecked. On Linux the kernel's own path for the open descriptor is compared,
// which closes a path component swapped mid-check. Elsewhere Node has no descriptor-path lookup, so
// a fresh resolution's device and inode are compared, which narrows that window but cannot close it
// against repeated timed swaps. Refusals and read errors never print the path.
//
// `label` names the file in messages, and `location` the accepted roots. With `extension`, the
// resolved name must end in it, so a link cannot pass another kind of file off as one.
export function readGuardedFile(file, { roots, label, location, extension = null }) {
  let resolved;
  try {
    resolved = fs.realpathSync(file);
  } catch {
    throw new Error(`${label} was not found (path not printed)`);
  }
  if (!roots.some((root) => resolved.startsWith(root.endsWith(path.sep) ? root : root + path.sep))) {
    throw new Error(`${label} must be inside ${location} (${roots.join(" or ") || "none available"})`);
  }
  if (isDeniedSecret(resolved)) throw new Error(`${label} matches the read-secrets credential denylist (path not printed)`);
  if (extension && !resolved.endsWith(extension)) throw new Error(`${label} must be a ${extension} file`);
  let fd;
  try {
    fd = fs.openSync(resolved, OPEN_FLAGS);
    const opened = fs.fstatSync(fd);
    if (!opened.isFile()) throw new Error(`${label} must be a regular file`);
    if (pathMoved(fd, opened, resolved)) throw new Error(`${label} changed while it was being checked (path not printed)`);
    return fs.readFileSync(fd, "utf8");
  } catch (error) {
    if (!error.code) throw error;
    throw new Error(`${label} could not be read (${error.code}; path not printed)`);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

// Whether `resolved` no longer leads to the file opened as `fd`, whose `fstat` is `opened`.
function pathMoved(fd, opened, resolved) {
  const recheck = fs.realpathSync(resolved);
  const current = fs.statSync(recheck);
  return recheck !== resolved || current.dev !== opened.dev || current.ino !== opened.ino
    || (process.platform === "linux" && fs.readlinkSync(`/proc/self/fd/${fd}`) !== resolved);
}

// Creates `name` holding `text` in a folder an agent names to a command that runs outside its sandbox,
// and returns the file's path. The folder must exist: a missing path cannot be resolved, so one below a
// link would pass by its name and could lead anywhere. A folder in a Git checkout is refused even when
// it is under a temporary folder, and an existing file is never replaced or followed as a link. The file is
// created empty and rechecked as `readGuardedFile` does, with the same remaining window, before any text
// goes in, so a folder swapped for a link meanwhile leaves an empty file behind it instead of the text.
export function createGuardedFile(folder, name, text, { roots = bodyRoots() } = {}) {
  let resolved = null;
  try {
    resolved = fs.realpathSync(folder);
    if (!fs.statSync(resolved).isDirectory()) resolved = null;
  } catch {
    resolved = null;
  }
  if (!resolved) throw new Error(`${folder} is not an existing folder; create it first, or use the one \`roborepo scratch <name>\` prints`);
  if (!isBodyLocation(resolved, roots)) throw new Error(`${folder} must be inside a system temp directory or the scratch folder (${roots.join(" or ") || "none available"})`);
  const checkout = checkoutAbove(resolved);
  if (checkout) throw new Error(`${folder} is inside the Git checkout ${checkout}; use a folder outside any checkout`);
  const file = path.join(resolved, name);
  let fd;
  try {
    fd = fs.openSync(file, "wx");
    if (pathMoved(fd, fs.fstatSync(fd), file)) throw new Error(`${folder} changed while the file was being created; nothing was written to it`);
    fs.writeFileSync(fd, text);
  } catch (error) {
    if (!error.code) throw error;
    throw new Error(error.code === "EEXIST" ? `${file} already exists and was not changed; use another folder, such as a new one from \`roborepo scratch <name> --fresh\`` : `${file} could not be created (${error.code})`);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  return file;
}

function checkoutAbove(folder) {
  for (let current = folder; ; current = path.dirname(current)) {
    if (fs.existsSync(path.join(current, ".git"))) return current;
    if (path.dirname(current) === current) return null;
  }
}

// The body file `roborepo delivery pr-body` and `pr-open` send to the pull request, and the reply
// `review-threads reply` posts. `label` names the file in refusals.
export function readBodyFile(file, { roots = bodyRoots(), label = "PR body file" } = {}) {
  return readGuardedFile(file, { roots, label, location: "a system temp directory or the scratch folder" });
}
