// Copies one finished article into its repository's folder. `roborepo case-study save` runs this
// outside the agent's sandbox without a prompt, so all it ever does there is create one new file in
// the folder the user configured.
import fs from "node:fs";
import path from "node:path";
import { acquireExclusiveLock, releaseExclusiveLock } from "../../scripts/cli/exclusive-lock.mjs";
import { caseStudyFilename } from "./filename.mjs";
import { findSavedCaseStudy, recordSavedCaseStudy } from "./ledger.mjs";
import { caseStudyStatePath } from "./state-file.mjs";

const LOCK_WAIT_MS = 10_000;

// Returns the ledger entry. When any step fails, it removes what it created and throws; an error
// from the operating system keeps its `code`.
//
// One save at a time, from the duplicate check through the ledger entry: two saves of the same
// plan would otherwise both pass the check and each leave an article, and two saves of any plans
// would each rewrite the ledger from the same snapshot and drop the other's entry.
export function saveCaseStudy(options) {
  const lockPath = caseStudyStatePath(options.stateRoot, "save.lock");
  const handle = acquireExclusiveLock(lockPath, LOCK_WAIT_MS);
  if (handle == null) throw new Error(`Another case study save is running (${lockPath}); try again when it finishes`);
  try {
    return saveLocked(options);
  } finally {
    releaseExclusiveLock(handle, lockPath);
  }
}

function saveLocked({ stateRoot, home, repositoryId, planId, destination, markdown, now = new Date() }) {
  const existing = findSavedCaseStudy(stateRoot, { repositoryId, planId });
  if (existing) throw new Error(`Plan ${planId} already has a case study: ${existing.path}`);
  const filename = caseStudyFilename(markdown);
  const target = path.join(destination, filename);
  requireUsableFolder(destination, home);

  const entry = { planId, repositoryId, path: target, savedAt: now.toISOString() };
  const undo = [];
  const startingFolder = process.cwd();
  try {
    if (!isDirectory(destination)) {
      const parent = enterCheckedFolder(path.dirname(destination), home);
      fs.mkdirSync(path.basename(destination));
      const made = fs.lstatSync(path.basename(destination));
      undo.push(() => removeIfSame(parent, path.basename(destination), made, fs.rmdirSync));
    }
    const folder = enterCheckedFolder(destination, home);
    // Created by its bare name inside the folder the process now stands in, so no link swapped into
    // the path since the check can move the file elsewhere.
    const fd = createFile(filename, target);
    try {
      const created = fs.fstatSync(fd);
      undo.push(() => removeIfSame(folder, filename, created, fs.rmSync));
      fs.writeFileSync(fd, markdown);
    } finally {
      fs.closeSync(fd);
    }
    process.chdir(startingFolder);
    recordSavedCaseStudy(stateRoot, entry);
  } catch (error) {
    for (const step of undo.reverse()) attempt(step);
    throw error;
  } finally {
    attempt(() => process.chdir(startingFolder));
  }
  return entry;
}

// Why the destination cannot take an article, or null. Only its last folder may be missing, so a
// mistyped or unmounted path is refused instead of growing a new tree.
export function folderProblem(destination, home) {
  if (isDirectory(destination)) return linkProblem(destination, home);
  if (fs.lstatSync(destination, { throwIfNoEntry: false })) return `${destination} is not a folder`;
  const parent = path.dirname(destination);
  return isDirectory(parent) ? linkProblem(parent, home) : `The folder ${parent} does not exist`;
}

// The configured folder can sit in a checkout an agent may write, and an agent could swap it for a
// link to a folder it may not. So the path must hold no link, except on the way to the account's home.
function linkProblem(folder, home) {
  const expected = expectedRealPath(folder, home);
  const real = fs.realpathSync(folder);
  return real === expected ? null : linkMessage(folder, real);
}

function expectedRealPath(folder, home) {
  const fromHome = path.relative(home, folder);
  const insideHome = fromHome !== ".." && !fromHome.startsWith(`..${path.sep}`) && !path.isAbsolute(fromHome);
  return insideHome ? path.join(fs.realpathSync(home), fromHome) : folder;
}

function linkMessage(folder, real) {
  return `${folder} is, or is inside, a link that leads to ${real}; if that is intended, set the folder by its real path with roborepo case-study config`;
}

// Makes the folder the process's working directory, then checks the folder it actually stands in.
// The working directory holds that folder itself, not its path, so a later swap of any part of the
// path cannot change where a bare file name lands. Returns the real path it checked.
function enterCheckedFolder(folder, home) {
  process.chdir(folder);
  const real = process.cwd();
  if (!samePath(real, expectedRealPath(folder, home), folder)) throw new Error(linkMessage(folder, real));
  return real;
}

// The working directory spells each folder as the disk stores it, while the configured path may use
// other letter case. Where the disk ignores case, such paths are the same folder, not a link.
function samePath(real, expected, folder) {
  if (real === expected) return true;
  return real.toLowerCase() === expected.toLowerCase() && ignoresCase(folder);
}

function ignoresCase(folder) {
  const flipped = folder.replace(/[A-Za-z](?=[^/\\]*$)/, (letter) => (letter === letter.toLowerCase() ? letter.toUpperCase() : letter.toLowerCase()));
  if (flipped === folder) return false;
  const [a, b] = [fs.statSync(folder, { throwIfNoEntry: false }), fs.statSync(flipped, { throwIfNoEntry: false })];
  return Boolean(a && b && a.ino === b.ino && a.dev === b.dev);
}

function requireUsableFolder(destination, home) {
  const problem = folderProblem(destination, home);
  if (problem) throw new Error(problem);
}

// "wx" creates the file or fails: it never overwrites an existing file and never follows a link at
// the final name. Links earlier in the path are ruled out by creating the file by its bare name
// inside a checked working directory.
function createFile(filename, target) {
  try {
    return fs.openSync(filename, "wx");
  } catch (error) {
    if (error.code === "EEXIST") throw new Error(`${target} already exists; give the draft another title`);
    throw error;
  }
}

// Undo removes only the entry this save created: it stands in the folder it checked and compares
// identities first, so a path changed since then never costs anyone else's file.
function removeIfSame(folder, name, stat, remove) {
  process.chdir(folder);
  if (process.cwd() !== folder) return;
  const current = fs.lstatSync(name, { throwIfNoEntry: false });
  if (current?.ino === stat.ino && current.dev === stat.dev) remove(name);
}

function isDirectory(folder) {
  return fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory() ?? false;
}

// A clean-up step that fails must not hide the error that caused it.
function attempt(step) {
  try {
    step();
  } catch {
    // The original error is reported instead.
  }
}
