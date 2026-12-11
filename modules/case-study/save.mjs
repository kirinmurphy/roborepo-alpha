// Copies one finished article into its repository's folder. `roborepo case-study save` runs this
// outside the agent's sandbox without a prompt, so all it ever does there is create one new file in
// the folder the user configured.
import fs from "node:fs";
import path from "node:path";
import { caseStudyFilename } from "./filename.mjs";
import { findSavedCaseStudy, recordSavedCaseStudy } from "./ledger.mjs";
import { caseStudyStatePath } from "./state-file.mjs";
import { acquireExclusiveLock, releaseExclusiveLock } from "../../scripts/cli/exclusive-lock.mjs";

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
  const target = path.join(destination, caseStudyFilename(markdown));
  requireUsableFolder(destination, home);

  const entry = { planId, repositoryId, path: target, savedAt: now.toISOString() };
  const undo = [];
  try {
    if (!isDirectory(destination)) {
      fs.mkdirSync(destination);
      undo.push(() => fs.rmdirSync(destination));
    }
    const fd = createFile(target);
    try {
      const created = fs.fstatSync(fd);
      undo.push(() => isSameFile(target, created) && fs.rmSync(target));
      // Checked again now that the file exists: a folder swapped for a link since the first check
      // gets an empty file at most, never the article.
      requireUsableFolder(destination, home);
      if (!isSameFile(target, created)) throw new Error(`${destination} changed during the save`);
      fs.writeFileSync(fd, markdown);
    } finally {
      fs.closeSync(fd);
    }
    recordSavedCaseStudy(stateRoot, entry);
  } catch (error) {
    for (const step of undo.reverse()) attempt(step);
    throw error;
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
  const fromHome = path.relative(home, folder);
  const insideHome = fromHome !== ".." && !fromHome.startsWith(`..${path.sep}`) && !path.isAbsolute(fromHome);
  const expected = insideHome ? path.join(fs.realpathSync(home), fromHome) : folder;
  const real = fs.realpathSync(folder);
  return real === expected ? null : `${folder} is, or is inside, a link that leads to ${real}; if that is intended, set the folder by its real path with roborepo case-study config`;
}

function requireUsableFolder(destination, home) {
  const problem = folderProblem(destination, home);
  if (problem) throw new Error(problem);
}

// "wx" creates the file or fails: it never overwrites one and never follows a link.
function createFile(target) {
  try {
    return fs.openSync(target, "wx");
  } catch (error) {
    if (error.code === "EEXIST") throw new Error(`${target} already exists; give the draft another title`);
    throw error;
  }
}

function isDirectory(folder) {
  return fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory() ?? false;
}

function isSameFile(file, stat) {
  const current = fs.lstatSync(file, { throwIfNoEntry: false });
  return current?.ino === stat.ino && current.dev === stat.dev;
}

// A clean-up step that fails must not hide the error that caused it.
function attempt(step) {
  try {
    step();
  } catch {
    // The original error is reported instead.
  }
}
