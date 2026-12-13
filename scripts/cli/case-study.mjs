// `roborepo case-study config|where|save`: where a repo's case studies go, and saving one there.
//
// `save` is allowed without a prompt and runs outside Claude's sandbox, so it trusts nothing an agent
// can set: the destination comes from settings the sandbox cannot write, the draft from the scratch
// store alone, and both are located from the account's own home, never from the environment.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import {
  caseStudyScratchName,
  destinationProblem,
  findSavedCaseStudy,
  folderProblem,
  readSettings,
  resolveDestination,
  saveCaseStudy,
  settingsPathFor,
  updateSettings,
} from "../../modules/case-study/index.mjs";
import { planRepositoryIdentity } from "../../modules/plan-suite/index.mjs";
import { isValidPlanId } from "../../modules/plan-suite/plan-id.mjs";
import { shellQuote } from "../harnesses/shell-quote.mjs";
import { databaseHome, readGuardedFile, scratchRoots } from "./guarded-file.mjs";
import { STATE_ROOT } from "./roots.mjs";

const USAGE = {
  config: "Usage: roborepo case-study config --destination <path-with-{repo}> | --repo <repo-id> [--destination <path>] [--anonymize <true|false>]",
  where: "Usage: roborepo case-study where [<plan-id>] [--json]",
  save: "Usage: roborepo case-study save <plan-id> <draft.md> [--json]",
};
// The same line is the case-study package's setup `command` in its package.config.json; this copy
// serves `where` and `save`, which do not load the package catalog. case-study-command-check
// holds them equal.
export const CONFIGURE_COMMAND = 'roborepo case-study config --destination "<folder>/{repo}"';
// The portal's way in is named too: it sets the folder without the prompt the command raises for an agent.
const noFolderReason = (repositoryId) =>
  `No case study folder is set (repo id ${repositoryId}). Set it on the /case-study row of the portal's Agents page (roborepo web), or with the command`;
// What a harness sandbox, or the folder's own permissions, answers to a write.
const WRITE_REFUSED = new Set(["EPERM", "EACCES", "EROFS"]);

// Prints one report for every outcome, refusals included, and exits 1 for a refusal.
export function caseStudyCommand(argv) {
  const { lines, ...report } = runCaseStudy(argv);
  if (argv.includes("--json")) console.log(JSON.stringify(report, null, 2));
  else if (report.ok) console.log(lines.join("\n"));
  else console.error([report.reason, ...(report.command ? [`Run: ${report.command}`] : [])].join("\n"));
  if (!report.ok) process.exitCode = 1;
}

// `home` is the account's home from the user database. Checks pass their own roots; the command line
// cannot.
export function runCaseStudy([operation, ...args], { stateRoot = STATE_ROOT, home = databaseHome(), cwd = process.cwd() } = {}) {
  const context = { stateRoot, home, cwd };
  try {
    if (operation === "config") return configure(args, context);
    if (operation === "where") return where(args, context);
    if (operation === "save") return save(args, context);
    throw new Error(Object.values(USAGE).join("\n"));
  } catch (error) {
    return { ok: false, reason: [error.message, error.resolution].filter(Boolean).join(" ") };
  }
}

function configure(args, { stateRoot }) {
  const { values, positionals } = parse(args, { repo: { type: "string" }, destination: { type: "string" }, anonymize: { type: "string" } }, USAGE.config);
  const { repo, destination, anonymize } = values;
  // The default holds only a destination; hiding the project's name is decided per repo.
  if (positionals.length || (destination === undefined && anonymize === undefined) || (anonymize !== undefined && !repo)) throw new Error(USAGE.config);
  if (repo !== undefined && !/^(git|local):\S+$/.test(repo)) throw new Error("--repo takes the repo id `roborepo case-study where` prints, such as git:github.com/<owner>/<repo>");
  if (anonymize !== undefined && !["true", "false"].includes(anonymize)) throw new Error("--anonymize takes true or false");
  const problem = destination === undefined ? null : destinationProblem(destination);
  if (problem) throw new Error(problem);
  const changes = {
    ...(destination === undefined ? {} : { destination }),
    ...(anonymize === undefined ? {} : { anonymize: anonymize === "true" }),
  };
  updateSettings(stateRoot, { repositoryId: repo ?? null, changes });
  const set = Object.entries(changes).map(([key, value]) => `${key} = ${value}`).join(", ");
  return { ok: true, lines: [`Saved for ${repo ?? "every repo without its own folder"}: ${set}`, `Settings: ${settingsPathFor(stateRoot)}`] };
}

function where(args, { stateRoot, home: accountHome, cwd }) {
  const home = accountHome ?? os.homedir();
  const { positionals } = parse(args, { json: { type: "boolean" } }, USAGE.where);
  if (positionals.length > 1) throw new Error(USAGE.where);
  const [planId] = positionals;
  if (planId !== undefined) requirePlanId(planId);
  const { name, repositoryId } = planRepositoryIdentity({ cwd });
  const { destination, anonymize } = resolveDestination(readSettings(stateRoot), { name, repositoryId }, home);
  const saved = planId === undefined ? null : findSavedCaseStudy(stateRoot, { repositoryId, planId });
  const scratch = planId === undefined ? null : caseStudyScratchName({ repositoryId, planId });
  const report = { repository: { name, repositoryId }, destination, anonymize, saved, scratch };
  if (destination === null) return { ok: false, ...report, reason: noFolderReason(repositoryId), command: CONFIGURE_COMMAND };
  // Found here, an unusable folder costs nothing; found by `save`, it costs a finished article its place.
  const problem = folderProblem(destination, home);
  if (problem) return { ok: false, ...report, reason: `${problem}; the case study folder for ${repositoryId} is ${destination}` };
  return {
    ok: true,
    ...report,
    lines: [
      `Repo: ${name} (${repositoryId})`,
      `Folder: ${destination}`,
      `Anonymize: ${anonymize}`,
      ...(scratch ? [`Scratch name for ${planId}: ${scratch}`] : []),
      ...(saved ? [`Saved for ${planId}: ${saved.path}`] : []),
    ],
  };
}

function save(args, { stateRoot, home, cwd }) {
  const { positionals } = parse(args, { json: { type: "boolean" } }, USAGE.save);
  if (positionals.length !== 2) throw new Error(USAGE.save);
  const [planId, draft] = positionals;
  requirePlanId(planId);
  requireOwnStateRoot(stateRoot, home);
  const markdown = readGuardedFile(path.resolve(cwd, draft), {
    roots: scratchRoots(home),
    label: "Case study draft",
    location: "the scratch folder",
    extension: ".md",
  });
  const { name, repositoryId, primary } = planRepositoryIdentity({ cwd });
  const { destination } = resolveDestination(readSettings(stateRoot), { name, repositoryId }, home);
  if (destination === null) return { ok: false, reason: noFolderReason(repositoryId), command: CONFIGURE_COMMAND };
  try {
    const entry = saveCaseStudy({ stateRoot, home, repositoryId, planId, destination, markdown });
    return { ok: true, ...entry, lines: [`Saved ${entry.path}`] };
  } catch (error) {
    if (!WRITE_REFUSED.has(error.code)) throw error;
    // The primary checkout, because a plan's own worktree is gone once the plan is closed.
    const command = `cd ${shellQuote(primary)} && roborepo case-study save ${planId} ${shellQuote(path.resolve(cwd, draft))}`;
    return { ok: false, status: "write-refused", reason: `This session may not write the case study (${error.message}). Run the command in your own terminal.`, command };
  }
}

// With the state root moved, an agent could supply its own settings file, and so its own destination.
function requireOwnStateRoot(stateRoot, home) {
  const own = home && realpathOrNull(path.join(home, ".roborepo"));
  if (own && realpathOrNull(stateRoot) === own) return;
  throw new Error("case-study save works only with your account's own ~/.roborepo; unset ROBOREPO_STATE_ROOT and any HOME override");
}

function requirePlanId(planId) {
  if (!isValidPlanId(planId)) throw new Error(`Not a plan id: ${JSON.stringify(planId)}`);
}

function parse(args, options, usage) {
  try {
    return parseArgs({ args, options, allowPositionals: true });
  } catch {
    throw new Error(usage);
  }
}

function realpathOrNull(value) {
  try {
    return fs.realpathSync(value);
  } catch {
    return null;
  }
}
