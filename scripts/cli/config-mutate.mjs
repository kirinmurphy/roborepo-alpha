import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { repoRoot } from "./paths.mjs";
import { requireDevelopmentCheckout } from "./roots.mjs";
import { enablePackage, disablePackage, findPackage } from "./packages.mjs";
import { loadPackageCatalog, unavailablePackageMessage } from "./package-catalog.mjs";
import { listSourceSkills } from "./skill-files.mjs";
import {
  loadPermissionManifest,
  readPermissionOverrides,
  renderPermissionsToHome,
  resolveBehaviors,
  resolveArbitraryCommands,
} from "./permissions-render.mjs";
import { enabledAgentIdentityProviderIds } from "./agent-identity-package.mjs";
import { commandOverridesPath, stateSkillsDir } from "./state-paths.mjs";
import { listHarnessProviders } from "../harnesses/registry.mjs";
import { isProviderEnabled, readHarnessState } from "../harnesses/state.mjs";
import { resolveHarnessPath } from "../harnesses/paths.mjs";
import { assertHarnessWriteAllowed } from "./harness-write-guard.mjs";
import { harnessInstalled } from "../harnesses/installed.mjs";

// Shared mutation core for the interactive config controls (terminal `onboard` + web POST endpoints).
// Every function here is harness-agnostic and returns a plain { ok, message } result instead of
// calling process.exit, so the HTTP server can surface failures without dying. The terminal path
// reuses the same primitives and prints the message.

const SHARED_SKILLS_DIR = path.join(repoRoot, "globals", "system", "skills");
// Machine-local skill cache. Harness skill dirs point at these copies; the cache is the thing that
// survives across harness presence/absence and gives us one shared install source per machine.
const SKILLS_DIR = stateSkillsDir;
// Every registered provider's live skills dir (~/.claude/skills, ~/.codex/skills, ...), resolved
// through the provider manifest's "skills" path — a live filesystem location this machine actually
// reads/writes, so the expanded absolute path (not the raw "~/..." string) is correct here, unlike
// skill-command-config.mjs's skillFilePath which renders that same path as portable text into a
// repo-committed generated file. Only present roots are touched below.
const HARNESS_SKILLS = listHarnessProviders().map(({ id, manifest }) => ({ id, dir: resolveHarnessPath(manifest, "skills") }));
// Ownership marker written inside each builtin-managed skill copy. Copies (not symlinks) carry no
// intrinsic "this is ours" signal, so the marker is how prune / native-skill detection tell a
// roborepo copy apart from a user's native skill of the same name.
const MANAGED_MARKER = ".builtin-managed";

// A harness skill entry is builtin-managed when it is a symlink into the machine-local cache.
function isManagedSkill(target) {
  try {
    return fs.lstatSync(target).isSymbolicLink() && fs.readlinkSync(target).startsWith(SKILLS_DIR);
  } catch {
    return false;
  }
}

function skillCachePath(id) {
  return path.join(SKILLS_DIR, id);
}

function dirMatches(src, dest) {
  let srcEntries;
  let destEntries;
  try {
    srcEntries = fs.readdirSync(src, { withFileTypes: true });
    destEntries = fs.readdirSync(dest, { withFileTypes: true });
  } catch {
    return false;
  }
  const srcNames = srcEntries.map((ent) => ent.name).filter((name) => name !== MANAGED_MARKER).sort();
  const destNames = destEntries.map((ent) => ent.name).filter((name) => name !== MANAGED_MARKER).sort();
  if (srcNames.length !== destNames.length) return false;
  for (let i = 0; i < srcNames.length; i += 1) {
    if (srcNames[i] !== destNames[i]) return false;
  }
  for (const name of srcNames) {
    const srcPath = path.join(src, name);
    const destPath = path.join(dest, name);
    let srcStat;
    let destStat;
    try {
      srcStat = fs.lstatSync(srcPath);
      destStat = fs.lstatSync(destPath);
    } catch {
      return false;
    }
    if (srcStat.isDirectory() && destStat.isDirectory()) {
      if (!dirMatches(srcPath, destPath)) return false;
      continue;
    }
    if (srcStat.isSymbolicLink() || destStat.isSymbolicLink()) return false;
    if (srcStat.isFile() && destStat.isFile()) {
      if (!fs.readFileSync(srcPath).equals(fs.readFileSync(destPath))) return false;
      continue;
    }
    return false;
  }
  return true;
}

function ensureSkillCache(id, { dryRun = false } = {}) {
  const srcAbs = packageSkillSource(id) || path.join(SHARED_SKILLS_DIR, id);
  const cacheAbs = skillCachePath(id);
  const marker = path.join(cacheAbs, MANAGED_MARKER);
  if (!fs.existsSync(srcAbs)) return { ok: false, message: `unknown skill: ${id}` };

  if (fs.existsSync(cacheAbs) && !fs.lstatSync(cacheAbs).isDirectory()) {
    if (!dryRun) fs.rmSync(cacheAbs, { recursive: true, force: true });
  }
  if (fs.existsSync(cacheAbs) && fs.existsSync(marker) && dirMatches(srcAbs, cacheAbs)) {
    return { ok: true, message: `ok: ${cacheAbs}` };
  }

  if (!dryRun) {
    fs.mkdirSync(path.dirname(cacheAbs), { recursive: true });
    fs.rmSync(cacheAbs, { recursive: true, force: true });
    fs.cpSync(srcAbs, cacheAbs, { recursive: true });
    fs.writeFileSync(marker, "");
  }
  return { ok: true, message: `copy: ${cacheAbs} <- ${srcAbs}` };
}

// A symlink is ours to replace when it points into the cache, or when it points at nothing: a link
// to a missing folder cannot be a working user skill, and callers only reach here for a name they
// are installing (a link left by an old or temporary cache is the usual case). A symlink to an
// existing folder elsewhere, or a real directory, belongs to the user and is a conflict.
function linkSkillView(cacheAbs, target, { dryRun = false } = {}) {
  let stat = null;
  try {
    stat = fs.lstatSync(target);
  } catch {}
  if (stat && !stat.isSymbolicLink()) return { state: "conflict" };
  if (stat) {
    const current = fs.readlinkSync(target);
    if (current === cacheAbs) return { state: "ok" };
    if (!current.startsWith(SKILLS_DIR + path.sep) && fs.existsSync(target)) return { state: "conflict" };
  }
  if (!dryRun) {
    assertHarnessWriteAllowed(target);
    if (stat) fs.unlinkSync(target);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.symlinkSync(cacheAbs, target);
  }
  return { state: "linked" };
}

// --------------------------------------------------------------------------- packages

// `cascade` disables the selected packages that include `id` along with it; without it, a disable
// they block fails with `includedBy` naming them.
export async function mutatePackage(id, enabled, { dryRun = false, cascade = false } = {}) {
  if (!findPackage(id)) {
    return { ok: false, message: unavailablePackageMessage(id) };
  }
  const changed = new Set();
  try {
    const flags = [...(dryRun ? ["--dry-run"] : []), ...(cascade && !enabled ? ["--cascade"] : [])];
    const result = enabled
      ? await enablePackage([id, ...flags], changed)
      : await disablePackage([id, ...flags], changed);
    return {
      ok: result.ok,
      message: mutationMessage(id, enabled, result),
      outcomes: result.outcomes,
      recommendations: result.recommendations || [],
      // Setup steps the portal asks for once the enable has applied (package-setup.mjs).
      setup: result.setup || [],
      keptOnBy: result.keptOnBy || [],
      changedPackageIds: [...changed],
    };
  } catch (err) {
    return {
      ok: false,
      message: String(err?.message || err),
      outcomes: [],
      recommendations: [],
      setup: [],
      keptOnBy: [],
      includedBy: err?.includedBy || [],
      changedPackageIds: [...changed],
    };
  }
}

// One line for the portal toast: the target's own outcome, plus what kept it on or went wrong.
function mutationMessage(id, enabled, result) {
  const own = result.outcomes.find((entry) => entry.id === id);
  if (result.keptOnBy?.length) return `${id} stays on: included in ${result.keptOnBy.join(", ")}`;
  const failed = result.outcomes.find((entry) => entry.outcome === "blocked" || entry.outcome === "partial");
  if (failed) return `${failed.outcome}: ${failed.id}${failed.message ? ` (${failed.message})` : ""}`;
  return `${own?.outcome || (enabled ? "enabled" : "disabled")}: ${id}`;
}

// --------------------------------------------------------------------------- skills

// Node port of link_global_skills/link_skill_item (install-lib.sh): materialize a shared skill into
// the machine-local cache, then symlink each installed harness view to that cache entry. Install
// validates the skill exists in shared source; a real dir without our marker is a native skill and
// is left untouched, matching the bash behavior. The cache keeps the machine state self-contained
// so it survives the source (repo/package) going away.
export function setSkillInstalled(id, enabled, { dryRun = false } = {}) {
  const known = new Set([...packageSkillSources().keys(), ...listSourceSkills(SHARED_SKILLS_DIR)]);
  if (!known.has(id)) return { ok: false, message: `unknown skill: ${id}` };

  const touched = [];
  try {
    applySkillInstalled(id, enabled, { dryRun, touched });
  } catch (err) {
    for (const line of touched) console.log(line);
    return { ok: false, message: String(err?.message || err) };
  }
  for (const line of touched) console.log(line);
  return { ok: true, message: `${enabled ? "installed" : "removed"} skill: ${id}` };
}

function applySkillInstalled(id, enabled, { dryRun, touched }) {
  const cacheAbs = skillCachePath(id);
  if (enabled) {
    const cacheResult = ensureSkillCache(id, { dryRun });
    touched.push(cacheResult.message);
    for (const { id: harness, dir } of HARNESS_SKILLS) {
      if (!harnessInstalled(harness)) continue;
      const target = path.join(dir, id);
      const view = linkSkillView(cacheAbs, target, { dryRun });
      if (view.state === "conflict") {
        touched.push(`skip (native skill): ${target}`);
        continue;
      }
      touched.push(view.state === "linked" ? `link: ${target} -> ${cacheAbs}` : `ok: ${target}`);
    }
  } else {
    const targets = HARNESS_SKILLS
      .map(({ dir }) => path.join(dir, id))
      .filter((target) => isManagedSkill(target));
    // Check every harness entry before deleting the cache: a refusal after the delete would leave
    // links pointing at nothing.
    if (!dryRun) for (const target of targets) assertHarnessWriteAllowed(target);
    if (!dryRun) fs.rmSync(cacheAbs, { recursive: true, force: true });
    touched.push(`remove: ${cacheAbs}`);
    for (const target of targets) {
      if (!dryRun) fs.rmSync(target, { recursive: true, force: true });
      touched.push(`remove: ${target}`);
    }
  }
}

function packageSkillSource(id) {
  return packageSkillSources().get(id) || null;
}

function packageSkillSources() {
  const sources = new Map();
  for (const pkg of loadPackageCatalog({ includeUnavailable: true })) {
    for (const resource of pkg.resources || []) {
      if (resource.type === "skill") sources.set(resource.id, path.join(pkg.sourceRoot, resource.source));
    }
  }
  return sources;
}

// --------------------------------------------------------------------------- permissions
//
// Flat model: every behavior (named — write-files, delete-files, go-online, commit-code,
// push-code — or arbitrary, user-added) is independently deny/ask/allow. Personal choices
// live in commandOverridesPath (state-paths.mjs), layered on top of the repo-tracked manifest's
// defaults at render time, so `roborepo update` re-rendering the manifest never wipes them.
// The write itself is global harness config. When the command is run from a repo with a plans store,
// Codex receives that repo family's concrete worktree root and plans-store Git paths, because Codex
// permission profiles cannot express dynamic "current repo" roots.

// Deny/ask/allow are the only valid buckets a behavior/command can be set to. No "looser" concept
// remains — each behavior is independently reversible with the same three states, so there is no
// single "this drops all guardrails" action left to gate behind a confirm.
export const PERMISSION_BUCKETS = new Set(["deny", "ask", "allow"]);

// Arbitrary (non-named) commands are keyed by their joined tokens, e.g. ["docker", "run"] ->
// "docker run" — stable, human-readable, and matches how commandToClaude/renderCodexRule already
// join patterns for display.
function overrideKeyForCommand(tokens) {
  return tokens.map(String).join(" ");
}

export function readCommandOverrides() {
  return readPermissionOverrides();
}

function writeCommandOverrides(overrides) {
  fs.mkdirSync(path.dirname(commandOverridesPath), { recursive: true });
  fs.writeFileSync(commandOverridesPath, JSON.stringify(overrides, null, 2) + "\n");
}

// Set a NAMED behavior (by manifest id, e.g. "delete-files") to a bucket, or "default" to remove
// the override and revert to the manifest's own default for that behavior. Re-renders live global
// config immediately.
export function setBehaviorBucket(behaviorId, bucket) {
  if (bucket !== "default" && !PERMISSION_BUCKETS.has(bucket)) {
    return { ok: false, message: `unknown bucket: ${bucket} (expected deny | ask | allow | default)` };
  }
  let manifest;
  try {
    manifest = loadPermissionManifest();
  } catch (err) {
    return { ok: false, message: `cannot read permission manifest: ${String(err?.message || err)}` };
  }
  const known = (manifest.behaviors ?? []).some((b) => b.id === behaviorId);
  if (!known) return { ok: false, message: `unknown behavior: ${behaviorId}` };

  const overrides = readCommandOverrides();
  if (bucket === "default") delete overrides.behaviors[behaviorId];
  else overrides.behaviors[behaviorId] = bucket;
  return applyOverrides(manifest, overrides);
}

// Set an ARBITRARY command (not one of the named behaviors) to a bucket. `tokens` is the command
// split into argv-style parts, e.g. ["docker", "run"]. "default"/omitting removes it from the
// override file entirely (stops treating it as a tracked command).
export function setCommandBucket(tokens, bucket) {
  if (!Array.isArray(tokens) || tokens.length === 0 || !tokens.every((t) => typeof t === "string" && t)) {
    return { ok: false, message: "expected a non-empty array of command tokens" };
  }
  if (bucket !== "default" && !PERMISSION_BUCKETS.has(bucket)) {
    return { ok: false, message: `unknown bucket: ${bucket} (expected deny | ask | allow | default)` };
  }
  // A token becomes part of a rule in each harness's own format. `*` would turn one command into a
  // pattern over many, and a quote, backslash, or control character would end the string it is
  // written into (a Codex rule) and change the rule. Removing an override
  // stays possible whatever it holds.
  const unsafe = bucket === "default" ? undefined : tokens.find((token) => /[*"'\\\u0000-\u001f\u007f]/.test(token));
  if (unsafe !== undefined) {
    return { ok: false, message: `command token ${JSON.stringify(unsafe)} holds a character a permission rule cannot carry (*, a quote, a backslash, or a control character)` };
  }
  let manifest;
  try {
    manifest = loadPermissionManifest();
  } catch (err) {
    return { ok: false, message: `cannot read permission manifest: ${String(err?.message || err)}` };
  }
  const key = overrideKeyForCommand(tokens);
  const overrides = readCommandOverrides();
  if (bucket === "default") delete overrides.commands[key];
  else overrides.commands[key] = { tokens, bucket };
  return applyOverrides(manifest, overrides);
}

// --render and --check work on the tracked generated outputs (a development-checkout concern);
// without a flag the command applies permissions to live harness config.
export function permissionsCommand(args = []) {
  const invalid = args.filter((arg) => arg !== "--check" && arg !== "--render");
  if (invalid.length > 0 || args.length > 1) {
    console.error("usage: roborepo config permissions [--render|--check]");
    process.exit(2);
  }
  if (args.length === 1) {
    requireDevelopmentCheckout("rendering generated permission outputs");
    const scriptArgs = args[0] === "--check" ? ["--check"] : [];
    const result = spawnSync(process.execPath, [path.join(repoRoot, "scripts/build/render-agent-permissions.mjs"), ...scriptArgs], { stdio: "inherit" });
    process.exit(result.status ?? 1);
  }
  let manifest;
  try {
    manifest = loadPermissionManifest();
  } catch (err) {
    console.error(`cannot read permission manifest: ${String(err?.message || err)}`);
    process.exit(1);
  }
  const result = applyOverrides(manifest, readCommandOverrides());
  if (!result.ok) {
    console.error(result.message);
    process.exit(1);
  }
  console.log(result.message);
}

function applyOverrides(manifest, overrides) {
  try {
    writeCommandOverrides(overrides);
    const { touched } = renderPermissionsToHome({ manifest, overrides, cwd: process.cwd() });
    if (touched.length === 0) {
      return { ok: false, message: "no harness config found to write" };
    }
    for (const t of touched) console.log(`permissions: ${t}`);
    return { ok: true, message: "permissions updated" };
  } catch (err) {
    return { ok: false, message: String(err?.message || err) };
  }
}

// The permission category taxonomy, manifest-ordered. Consumers group the defaults list by this
// rather than hard-coding headings, so adding a category is a manifest edit and nothing else.
export function permissionCategories() {
  try {
    const manifest = loadPermissionManifest();
    return [...(manifest.categories ?? [])].sort((a, b) => (a.order ?? 99) - (b.order ?? 99));
  } catch {
    return [];
  }
}

// Which category an arbitrary command belongs to, by longest matching leading-token prefix. A
// command the rules do not name falls to defaultCategory rather than to an "uncategorized" bucket,
// so a user-added command always lands somewhere real. Longest-prefix wins so ["git","status"]
// (observability) beats the broader ["git"] (git) rule regardless of rule order in the manifest.
function commandCategory(manifest, tokens) {
  const spec = manifest.commandCategories;
  if (!spec) return null;
  let best = null;
  for (const rule of spec.rules ?? []) {
    const prefix = rule.prefix ?? [];
    if (prefix.length > tokens.length) continue;
    if (!prefix.every((token, i) => token === tokens[i])) continue;
    if (!best || prefix.length > best.length) best = { length: prefix.length, category: rule.category };
  }
  return best?.category ?? spec.defaultCategory ?? null;
}

// Effective behaviors (manifest defaults + personal overrides layered on top) plus the arbitrary
// commands (manifest.commands.allow defaults + personal additions/bucket changes), each carrying
// override status for display. This is the single source both config.mjs's buildBehaviorView
// (portal + onboard + `config status`) and any future consumer should read from — it's the merge
// point, not the manifest alone. Buckets follow the GitHub agent identity the same way the render does
// (`agentIdentityProviders`, default: the providers whose package is enabled), so the default shown is the one rendered.
//
// `bucket` is the person's setting. A harness that lacks a safeguard can render a row stricter than
// that (the safeguard floor), so each row also carries `harnessFloors`: one entry per enabled
// harness the floor changed or noted the row for, { harness, bucket, note }. `providers` defaults to
// the enabled harnesses that render permissions.
export function effectivePermissions({ agentIdentityProviders = enabledAgentIdentityProviderIds(), providers = enabledPermissionProviders() } = {}) {
  const manifest = loadPermissionManifest();
  const overrides = readCommandOverrides();
  const defaults = resolveBehaviors(manifest, {}, { agentIdentityProviders });
  const perHarness = providers.map((provider) => resolveBehaviors(manifest, overrides.behaviors, { agentIdentityProviders, provider }));
  const behaviors = resolveBehaviors(manifest, overrides.behaviors, { agentIdentityProviders }).map((b, i) => ({
    ...b,
    overridden: overrides.behaviors[b.id] != null,
    defaultBucket: defaults[i].bucket,
    category: manifest.behaviors.find((mb) => mb.id === b.id)?.category ?? null,
    harnessFloors: perHarness
      .map((rows, p) => ({ row: rows[i], harness: providers[p].manifest.displayName }))
      .filter(({ row }) => row.safeguardNote)
      .map(({ row, harness }) => ({ harness, bucket: row.bucket, note: row.safeguardNote })),
  }));
  const defaultAllowKeys = new Set((manifest.commands?.allow ?? []).map(overrideKeyForCommand));
  const arbitrary = resolveArbitraryCommands(manifest, overrides.commands).map((c) => {
    const key = overrideKeyForCommand(c.tokens);
    return {
      id: key,
      label: key,
      kind: "commands",
      commands: [c.tokens],
      bucket: c.bucket,
      overridden: overrides.commands[key] != null,
      defaultBucket: defaultAllowKeys.has(key) ? "allow" : null,
      category: commandCategory(manifest, c.tokens),
      arbitrary: true,
    };
  });
  return { behaviors, arbitrary };
}
// The enabled harnesses that render permissions. An unreadable harness state lists none, so the
// view falls back to the person's own settings rather than guessing which harnesses apply.
function enabledPermissionProviders() {
  let state;
  try {
    state = readHarnessState();
  } catch {
    return [];
  }
  return listHarnessProviders().filter((provider) => provider.manifest.capabilities.includes("permissions") && isProviderEnabled(state, provider.id));
}
