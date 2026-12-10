// Copies one finished article into its repository's folder. `roborepo case-study save` runs this
// outside the agent's sandbox without a prompt, so all it ever does there is create one new file in
// the folder the user configured.
import fs from "node:fs";
import path from "node:path";
import { caseStudyFilename } from "./filename.mjs";
import { findSavedCaseStudy, recordSavedCaseStudy } from "./ledger.mjs";

// Returns the ledger entry. When any step fails, it removes what it created and throws; an error
// from the operating system keeps its `code`.
export function saveCaseStudy({ stateRoot, repositoryId, planId, destination, markdown, now = new Date() }) {
  const existing = findSavedCaseStudy(stateRoot, { repositoryId, planId });
  if (existing) throw new Error(`Plan ${planId} already has a case study: ${existing.path}`);
  const target = path.join(destination, caseStudyFilename(markdown));
  const problem = folderProblem(destination);
  if (problem) throw new Error(problem);

  const entry = { planId, repositoryId, path: target, savedAt: now.toISOString() };
  const undo = [];
  try {
    if (!isDirectory(destination)) {
      fs.mkdirSync(destination);
      undo.push(() => fs.rmdirSync(destination));
    }
    const fd = createFile(target);
    undo.push(() => fs.rmSync(target, { force: true }));
    try {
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
export function folderProblem(destination) {
  if (isDirectory(destination)) return null;
  if (fs.existsSync(destination)) return `${destination} is not a folder`;
  const parent = path.dirname(destination);
  return isDirectory(parent) ? null : `The folder ${parent} does not exist`;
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

// A clean-up step that fails must not hide the error that caused it.
function attempt(step) {
  try {
    step();
  } catch {
    // The original error is reported instead.
  }
}
