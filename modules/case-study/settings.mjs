// Where each repository's case studies are saved, and whether they hide its name. Kept per user,
// because the destination is a path on this machine.
import fs from "node:fs";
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

// Sets the default destination when the case-study package turns on. The folder that will hold
// each repo's folder must already exist (for `~/notes/posts/{repo}`, `~/notes/posts`), so a mistyped
// path is refused now rather than at a close. Without `{repo}`, every repo shares one folder, whose
// parent must exist. Returns the destination saved.
export function setDefaultDestination(stateRoot, destination, { home }) {
  const problem = destinationProblem(destination);
  if (problem) throw new Error(problem);
  const expanded = expandHome(destination, home);
  const at = expanded.indexOf(REPO_PLACEHOLDER);
  // A placeholder that starts a name leaves the folder above it; one inside a name (`cs-{repo}`)
  // leaves the folder that name is in.
  const head = at < 0 ? expanded : expanded.slice(0, at);
  const base = at >= 0 && /[\\/]$/.test(head) ? path.resolve(head) : path.dirname(path.resolve(head));
  if (!fs.statSync(base, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`The folder ${base} does not exist`);
  // Without `{repo}` the destination is one path, which may already be there: it must be a folder.
  const target = at < 0 ? fs.statSync(path.resolve(expanded), { throwIfNoEntry: false }) : null;
  if (target && !target.isDirectory()) throw new Error(`${path.resolve(expanded)} is a file, not a folder`);
  updateSettings(stateRoot, { changes: { destination } });
  return destination;
}

// The default destination as a setting a package's setup asks for (scripts/cli/package-setup.mjs
// lists it as `case-study.destination`).
export const destinationSetting = {
  read: (stateRoot) => readSettings(stateRoot).destination ?? null,
  write: (stateRoot, value, { home }) => setDefaultDestination(stateRoot, value, { home }),
};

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
  return { destination: path.resolve(expandHome(configured.replaceAll(REPO_PLACEHOLDER, () => name), home)), anonymize };
}

// `destinationProblem` has already refused a `~` that no separator follows.
function expandHome(destination, home) {
  return destination.startsWith("~") ? path.join(home, destination.slice(1)) : destination;
}
