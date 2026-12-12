// Where each repository's case studies are saved, and whether they hide its name. Kept per user,
// because the destination is a path on this machine.
import path from "node:path";
import { caseStudyStatePath, readStateFile, writeStateFile } from "./state-file.mjs";

const EMPTY = Object.freeze({ schemaVersion: 1 });
const REPO_PLACEHOLDER = "{repo}";

export function settingsPathFor(stateRoot) {
  return caseStudyStatePath(stateRoot, "settings.json");
}

export function readSettings(stateRoot) {
  return readStateFile(settingsPathFor(stateRoot), EMPTY);
}

// Sets the default destination or, with `repositoryId`, that repository's overrides. `changes` holds
// only the fields to set; the others keep their value.
export function updateSettings(stateRoot, { repositoryId = null, changes }) {
  const settings = readSettings(stateRoot);
  const updated = repositoryId
    ? { ...settings, repos: { ...settings.repos, [repositoryId]: { ...settings.repos?.[repositoryId], ...changes } } }
    : { ...settings, ...changes };
  writeStateFile(settingsPathFor(stateRoot), updated);
}

// Why a configured destination cannot be used, or null.
export function destinationProblem(destination) {
  if (typeof destination === "string" && (path.isAbsolute(destination) || /^~[\\/]/.test(destination))) return null;
  return `The case study folder must be an absolute path or start with ~/, not ${JSON.stringify(destination)}`;
}

// `{ destination, anonymize }` for one repository. `destination` is null when nothing is configured.
// Only an explicit `false` names the real project.
export function resolveDestination(settings, { name, repositoryId }, home) {
  const override = settings.repos?.[repositoryId] ?? {};
  const anonymize = override.anonymize !== false;
  const configured = override.destination ?? settings.destination ?? null;
  if (configured === null) return { destination: null, anonymize };
  const problem = destinationProblem(configured);
  if (problem) throw new Error(problem);
  // `name` is the folder the repository sits in, which an agent can choose. A hidden name such as
  // `.git` or `.claude` would aim the save at a tool's own folder.
  if (configured.includes(REPO_PLACEHOLDER) && (!name || name.startsWith("."))) {
    throw new Error(`The repo name ${JSON.stringify(name)} cannot fill {repo}; set this repo's folder with: roborepo case-study config --repo ${repositoryId} --destination <path>`);
  }
  const expanded = configured.replaceAll(REPO_PLACEHOLDER, () => name);
  return { destination: path.resolve(expanded.startsWith("~") ? path.join(home, expanded.slice(1)) : expanded), anonymize };
}
