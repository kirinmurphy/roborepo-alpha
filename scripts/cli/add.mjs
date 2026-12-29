// `roborepo add skill <folder|github-url>`: the short path for a skill the user already has. A folder
// becomes an ordinary workspace package (the Local tab, `package inspect|disable|remove`, and the
// workspace's Git backup then work on it unchanged); a GitHub URL goes through the source add and
// install every other remote package takes. Either way the package is turned on (unless `--off`) and a receipt says
// what was written and how to inspect, turn off, or remove it. This module owns no package format:
// it builds one `skill` resource and hands writing, validation, install, and enable to the package
// modules.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { initializeWorkspace, workspacePackagesDir } from "./paths.mjs";
import { loadPackageCatalog, validatePackageCatalog } from "./package-catalog.mjs";
import { PackageMutationError, enablePackage, scaffoldPackage } from "./packages.mjs";
import { PackageServiceError, addSource, listAvailablePackages, listSources } from "./package-service.mjs";
import { installWithConfirmation } from "./package-source-command.mjs";
import { ADDED_SKILLS_CATEGORY, contentsSummary, normalizeGitUrl, readSkillFrontmatter } from "./package-source-git.mjs";
import { packageStatusSummary, withRequiredPackages } from "./package-status.mjs";
import { buildPackageLiveState, nativeSkillConflict, skillHarnessViews } from "./package-probes.mjs";
import { effectiveEnabledIds } from "./package-state.mjs";
import { makePrompter, selectMenu } from "./prompts.mjs";

const SLUG_RE = /^[a-z0-9][a-z0-9-]*$/;
const VALUED_FLAGS = new Set(["id", "package"]);
const SWITCH_FLAGS = new Set(["off", "yes", "json"]);
const USAGE = "usage: roborepo add skill <folder> [--id <id>] [--off] [--json]\n       roborepo add skill <github-url> [--package <id>] [--off] [--yes] [--json]";

export async function addCommand(args = []) {
  const json = args.includes("--json");
  // With --json, stdout carries only the receipt: progress the install and enable print goes to
  // stderr.
  const log = console.log;
  if (json) console.log = console.error;
  try {
    const { flags, positional } = parseArgs(args);
    let [kind, target] = positional;
    if (kind && kind !== "skill") throw new PackageServiceError(`roborepo add takes a kind first; only "skill" is supported\n${USAGE}`, { code: "usage" });
    if (!target) target = await askForTarget(flags);
    const receipt = isRemoteLocation(target)
      ? await addRemoteSkill(target, flags)
      : await addLocalSkill(target, flags);
    if (!receipt) return;
    if (json) process.stdout.write(`${JSON.stringify(receipt, null, 2)}\n`);
    else log(formatReceipt(receipt));
    // As with `package enable`: a partly applied package exits 0, an apply that stopped on an error 1.
    if (!receipt.package.applyOk) process.exitCode = 1;
  } catch (err) {
    if (!(err instanceof PackageServiceError) && !(err instanceof PackageMutationError)) throw err;
    console.error(err.message);
    process.exit(err.exitCode);
  } finally {
    console.log = log;
  }
}

function parseArgs(args) {
  const flags = new Map();
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    let [key, value] = arg.slice(2).split(/=(.*)/s);
    // A misspelled flag would otherwise be ignored, and a dropped `--off` turns the package on.
    if (!VALUED_FLAGS.has(key) && !SWITCH_FLAGS.has(key)) throw new PackageServiceError(`unknown option --${key}\n${USAGE}`, { code: "usage" });
    if (VALUED_FLAGS.has(key)) {
      if (value === undefined && args[i + 1] && !args[i + 1].startsWith("--")) value = args[++i];
      if (!value) throw new PackageServiceError(`--${key} needs a value\n${USAGE}`, { code: "usage" });
      flags.set(key, value);
    } else {
      // `--yes=false` must not read as `--yes`: it would skip the install's confirmation.
      if (value !== undefined) throw new PackageServiceError(`--${key} takes no value\n${USAGE}`, { code: "usage" });
      flags.set(key, true);
    }
  }
  return { flags, positional };
}

// Bare `roborepo add` (or `add skill` with nothing after it) asks on a terminal; anywhere else it
// is a usage error, since nothing can answer.
async function askForTarget(flags) {
  const prompter = makePrompter();
  if (!prompter.ask || flags.has("json")) throw new PackageServiceError(USAGE, { code: "usage" });
  try {
    const answer = await prompter.ask("Skill folder or GitHub URL: ");
    if (!answer) throw new PackageServiceError("nothing added", { code: "usage" });
    return answer.replace(/^~(?=$|\/)/, os.homedir());
  } finally {
    prompter.close();
  }
}

function isRemoteLocation(target) {
  return /^(https?:\/\/|github\.com\/|file:\/\/|ssh:\/\/|git@)/.test(String(target).trim());
}

// ---------------------------------------------------------------------------------------------
// A folder on this computer

async function addLocalSkill(target, flags) {
  if (flags.has("package") || flags.has("yes")) {
    throw new PackageServiceError("--package and --yes apply to a GitHub URL; a folder add names its package with --id and asks nothing", { code: "usage" });
  }
  const folder = path.resolve(target);
  if (!fs.existsSync(path.join(folder, "SKILL.md")) || !fs.statSync(folder).isDirectory()) {
    throw new PackageServiceError(`${target} is not a skill folder: it has no SKILL.md`, { code: "usage" });
  }
  const id = String(flags.get("id") || slugify(path.basename(folder)));
  if (!SLUG_RE.test(id)) throw new PackageServiceError(`invalid id: ${id}; use lowercase letters, digits, and dashes`, { code: "usage" });

  // Every refusal comes before initializeWorkspace, so a refused add writes nothing at all.
  const packageDir = path.join(workspacePackagesDir, id);
  refuseTakenId(id, packageDir);
  const conflict = nativeSkillConflict(id);
  if (conflict) throw new PackageServiceError(`${conflict}; choose another name with --id`, { code: "refused" });
  // Copying a folder that holds the workspace would copy the new package into itself.
  if (isInside(packageDir, folder)) {
    throw new PackageServiceError(`${target} contains your workspace; choose the skill's own folder`, { code: "refused" });
  }
  initializeWorkspace();

  const frontmatter = readSkillFrontmatter(path.join(folder, "SKILL.md"));
  const description = frontmatter.description || `Skill added from ${path.basename(folder)}.`;
  const resource = { type: "skill", id, source: `skills/${id}`, invocation: "auto", risk: "low" };
  const config = {
    schemaVersion: 1,
    id,
    label: titleize(id),
    description,
    lifecycle: "optional",
    presentation: { category: ADDED_SKILLS_CATEGORY },
    resources: [resource],
  };

  // Claim packageDir with a non-recursive mkdir, which fails if another add of the same id got there
  // first since refuseTakenId looked. Once claimed, the folder is ours to delete on any failure.
  try {
    fs.mkdirSync(path.dirname(packageDir), { recursive: true });
    fs.mkdirSync(packageDir);
  } catch (err) {
    if (err.code === "EEXIST") throw new PackageServiceError(`${id} was just added by another command; choose another name with --id`, { code: "refused" });
    throw err;
  }
  let written;
  try {
    ({ written } = scaffoldPackage(workspacePackagesDir, config, [{ path: resource.source, copyFrom: folder }]));
  } catch (err) {
    fs.rmSync(packageDir, { recursive: true, force: true });
    throw new PackageServiceError(`could not copy ${target}, so nothing was added: ${err.message}`, { code: "invalid" });
  }
  try {
    validatePackageCatalog(loadPackageCatalog({ includeUnavailable: true }));
  } catch (err) {
    fs.rmSync(packageDir, { recursive: true, force: true });
    throw new PackageServiceError(`${id} did not validate, so nothing was added: ${err.message}`, { code: "invalid" });
  }

  let enabled = null;
  if (!flags.has("off")) {
    try {
      enabled = await enablePackage([id]);
    } catch (err) {
      // Any failure here (the harness write guard throws a plain Error) leaves a valid package that
      // stays, so a retry with the same id would be refused as taken: say so and how to recover.
      throw new PackageServiceError(`added ${id} to your workspace at ${packageDir}, but could not turn it on: ${err.message}\nTurn it on later with roborepo package enable ${id}`, { code: "refused" });
    }
  }
  return receiptFor(id, {
    tab: "Local",
    enabled,
    wrote: written.map((rel) => (rel === "package.config.json" ? path.join(packageDir, rel) : `${path.join(packageDir, rel)}/`)).reverse(),
    copiedFrom: folder,
    removeNote: "leaves the folder in your workspace",
  });
}

// A package id already in the catalog, from any source, or a workspace folder of that name (even
// one that does not load as a package), is never overwritten.
function refuseTakenId(id, packageDir) {
  const existing = loadPackageCatalog({ includeUnavailable: true }).find((pkg) => pkg.id === id);
  if (existing) {
    throw new PackageServiceError(`a package named ${id} already exists (${existing.qualifiedName || id}); choose another name with --id`, { code: "refused" });
  }
  if (fs.existsSync(packageDir)) {
    throw new PackageServiceError(`${packageDir} already exists in your workspace; choose another name with --id`, { code: "refused" });
  }
}

// ---------------------------------------------------------------------------------------------
// A GitHub repo

async function addRemoteSkill(target, flags) {
  if (flags.has("id")) {
    throw new PackageServiceError("--id applies to a folder; a GitHub skill keeps the name its repo gives it", { code: "usage" });
  }
  let normalized;
  try {
    normalized = normalizeGitUrl(target);
  } catch (err) {
    throw new PackageServiceError(err.message, { code: "usage" });
  }
  // A repo that is already a source is reused rather than refused, so adding a second skill from
  // the same repo needs no extra step.
  const existing = listSources().find((source) => source.type === "git" && source.location === normalized.url);
  let sourceId;
  if (existing) {
    sourceId = existing.id;
  } else {
    const added = addSource({ location: target });
    sourceId = added.source.id;
    console.log(`added package source ${sourceId}: ${added.packages.length} package(s) available`);
    if (added.warning) console.log(added.warning);
  }
  const packageId = await choosePackage(sourceId, skillPackagesOf(sourceId), flags);
  const reference = `${sourceId}/${packageId}`;
  const installed = await installWithConfirmation(reference, flags);
  if (!installed) return null;
  const enabled = flags.has("off") ? null : await enablePackage([packageId]);
  const item = installed.result.installed.find((entry) => entry.qualifiedName === reference) || installed.result.installed.at(-1);
  return receiptFor(packageId, {
    tab: "Remote",
    enabled,
    installedFrom: { source: sourceId, repo: normalized.display, revision: item?.revision || null },
    removeNote: "turns it off and deletes the installed copy",
  });
}

// The packages a source offers that hold at least one skill, by id, whether or not installed. A
// rules-only package is `package install`'s to offer, not `add skill`'s.
function skillPackagesOf(sourceId) {
  const offered = listAvailablePackages().filter((pkg) => pkg.sourceId === sourceId);
  const withSkill = offered.filter((pkg) => (pkg.contents || contentsSummary(pkg.sourceRoot)).skills.length > 0);
  return [...new Set(withSkill.map((pkg) => pkg.id))];
}

async function choosePackage(sourceId, offered, flags) {
  const wanted = flags.get("package");
  if (wanted) {
    if (!offered.includes(wanted)) throw new PackageServiceError(`${sourceId} does not offer ${wanted}; it offers: ${offered.join(", ")}`, { code: "usage" });
    return wanted;
  }
  if (offered.length === 1) return offered[0];
  if (offered.length === 0) throw new PackageServiceError(`${sourceId} offers no skills`, { code: "unavailable" });
  if (!(process.stdin.isTTY && process.stdout.isTTY) || flags.has("json")) {
    throw new PackageServiceError(`${sourceId} offers several skills; choose one with --package <id>: ${offered.join(", ")} (the repo stays added as source ${sourceId}, so a rerun does not fetch it again)`, { code: "usage" });
  }
  const choice = await selectMenu(`${sourceId} offers several skills. Which one?`, offered.map((id) => ({ label: id, value: id })));
  if (!choice) throw new PackageServiceError("nothing added", { code: "usage" });
  return choice;
}

// ---------------------------------------------------------------------------------------------
// The receipt

// The facts the receipt prints, also returned as --json. `applied` lists each installed harness
// that now shows the skill; `blocked` gives each harness that does not, and why, from the live-state
// probes. `notApplied` is what the receipt's Not applied line prints: apply errors and probe problems,
// with a skill a harness shadows given by its per-harness reason rather than its probe detail, which
// opens with where the skill does load. `status` is the package's probed status (`enabled`, `partial`, or `disabled` when it is off).
// `on` is read back rather than taken from --off: `--off` on a package that was already on leaves it on.
function receiptFor(id, { tab, enabled = null, wrote = [], copiedFrom = null, installedFrom = null, removeNote }) {
  const catalog = loadPackageCatalog({ includeUnavailable: true });
  const pkg = catalog.find((entry) => entry.id === id);
  const on = effectiveEnabledIds(catalog).includes(id);
  const summary = packageStatusSummary(id, { catalog });
  // Probed with what it requires, as `package status` is, or each dependency would read missing.
  const live = buildPackageLiveState(withRequiredPackages(pkg, catalog), { effectiveIds: effectiveEnabledIds(catalog) }).get(id);
  const skillIds = (pkg?.resources || []).filter((resource) => resource.type === "skill").map((resource) => resource.id);
  const views = on ? skillIds.flatMap((skillId) => skillHarnessViews(skillId).map((view) => ({ ...view, skill: skillId }))) : [];
  const problems = (live?.components || []).filter((component) => component.desired && ["missing", "blocked"].includes(component.state));
  const applyErrors = (enabled?.outcomes || []).filter((outcome) => outcome.outcome === "blocked").map((outcome) => `${outcome.id}: ${outcome.message}`);
  const reasons = [...applyErrors, ...problems.map((component) => component.detail || `${component.type} ${component.id} ${component.state}`)];
  const nativeReason = (view) => `${view.label} uses its own skill named ${view.skill} at ${view.path}`;
  const blocked = views.filter((view) => view.state !== "linked").map((view) => ({ harness: view.harness, reason: view.state === "native" ? nativeReason(view) : `not linked into ${view.label}` }));
  const native = views.filter((view) => view.state === "native");
  const shadowed = (component) => component.type === "skill" && native.some((view) => view.skill === component.id);
  const notApplied = [...new Set([
    ...applyErrors,
    ...problems.filter((component) => !shadowed(component)).map((component) => component.detail || `${component.type} ${component.id} ${component.state}`),
    ...native.map(nativeReason),
  ])];
  return {
    kind: "skill",
    skills: skillIds,
    package: { id, tab, on, status: summary.status, applyOk: enabled ? enabled.ok : true, reason: reasons.join("; ") || null },
    wrote,
    copiedFrom,
    installedFrom,
    applied: [...new Set(views.filter((view) => view.state === "linked").map((view) => `${view.label} skills`))],
    blocked,
    notApplied,
    commands: {
      inspect: `roborepo package inspect ${id}`,
      disable: `roborepo package disable ${id}`,
      remove: `roborepo package remove ${id}`,
    },
    removeNote,
  };
}

function formatReceipt(receipt) {
  const label = (name) => `${name}:`.padEnd(13);
  const lines = [`Added skill: ${receipt.skills.join(", ") || receipt.package.id}`, ""];
  lines.push(`${label("Package")}${receipt.package.id} (${receipt.package.tab}, ${receipt.package.on ? "on" : "off"})`);
  receipt.wrote.forEach((file, index) => lines.push(`${index === 0 ? label("Wrote") : " ".repeat(13)}${tilde(file)}`));
  if (receipt.copiedFrom) lines.push(`${label("Copied from")}${tilde(receipt.copiedFrom)} (your copy is unchanged)`);
  if (receipt.installedFrom) {
    const at = receipt.installedFrom.revision ? ` at ${receipt.installedFrom.revision.slice(0, 12)}` : "";
    lines.push(`${label("Installed")}${receipt.installedFrom.repo}${at} (source ${receipt.installedFrom.source})`);
  }
  if (!receipt.package.on) lines.push(`${label("Applied")}nothing yet; turn it on with roborepo package enable ${receipt.package.id}`);
  else {
    lines.push(`${label("Applied")}${receipt.applied.join(", ") || "no harness"}`);
    if (receipt.package.status === "partial" || !receipt.package.applyOk) lines.push(`${label("Not applied")}${receipt.notApplied.join("; ") || "see roborepo package status"}`);
  }
  lines.push("");
  lines.push(`${label("Inspect")}${receipt.commands.inspect}`);
  lines.push(`${label("Turn off")}${receipt.commands.disable}`);
  lines.push(`${label("Remove")}${receipt.commands.remove}   (${receipt.removeNote})`);
  return lines.join("\n");
}

function tilde(file) {
  const home = os.homedir();
  return file === home || file.startsWith(`${home}${path.sep}`) ? `~${file.slice(home.length)}` : file;
}

function isInside(child, parent) {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function slugify(value) {
  return String(value).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

function titleize(id) {
  return id.split("-").map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(" ");
}
