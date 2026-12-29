import fs from "node:fs";
import path from "node:path";
import { repoRoot } from "./paths.mjs";
import { isMainModule } from "./roots.mjs";
import { recordConfigWrite } from "./write-log.mjs";
import { effectiveEnabledIds, ensureEnabledPackagesRegistry } from "./package-state.mjs";
import { loadPackageCatalog } from "./package-catalog.mjs";
import { listHarnessProviders, getHarnessProvider } from "../harnesses/registry.mjs";
import { resolveHarnessPath, hasHarnessPath } from "../harnesses/paths.mjs";
import { runsUnsupportedVersion } from "../harnesses/discovery.mjs";

const SHARED_RULES_DIR = "globals/system/rules/shared";
const CAPABILITY_RULES_DIR = "globals/system/rules/capabilities";

// The fragment directories one harness gets beyond the shared one, in render order: a directory per
// capability its manifest declares, when that capability has one, then the harness's own. Both are
// found by name (globals/system/rules/capabilities/<capability>, globals/system/rules/<id>), so a
// provider's rules follow from its manifest with no list to maintain here.
export function harnessRuleDirs(manifest) {
  const capabilityDirs = manifest.capabilities
    .map((capability) => `${CAPABILITY_RULES_DIR}/${capability}`)
    .filter((dir) => fs.existsSync(path.join(repoRoot, dir)));
  return [...capabilityDirs, `globals/system/rules/${manifest.id}`];
}

// Rule fragment source directories per harness, in render order: the shared ones, then the
// harness's own.
export function ruleDirsFor(providerId) {
  return [SHARED_RULES_DIR, ...harnessRuleDirs(getHarnessProvider(providerId).manifest)];
}

export function knownHarnessIds() {
  return listHarnessProviders().map((provider) => provider.id);
}

// Harness ids that declare a given capability. Use this instead of a literal id list anywhere a
// resource is being targeted at "the harnesses that support X" — a new provider then opts in by
// declaring the capability in its manifest, with no edit to the calling site. Returns ids in
// registry order so generated output (manifests, scaffolds) stays stable.
export function harnessIdsWithCapability(capability) {
  return listHarnessProviders()
    .filter((provider) => provider.manifest.capabilities.includes(capability))
    .map((provider) => provider.id);
}

// Live home rules file path for a harness — the provider manifest's "rules" path
// (~/.claude/CLAUDE.md, ~/.codex/AGENTS.md), resolved through the shared harness-path resolver
// so nothing outside a provider hardcodes ~/.claude or ~/.codex.
function homeRulesPath(harness) {
  return resolveHarnessPath(getHarnessProvider(harness).manifest, "rules");
}

// Marker that distinguishes roborepo render output from user-authored content.
const RENDER_HEADER = "# Generated Harness Rules";
const CODE_STYLE_BLOCK = "builtin-code-style";

// --------------------------------------------------------------------------- render

function squashBlankLines(text) {
  return text.replace(/\n{3,}/g, "\n\n");
}

// True when the file is a roborepo render output (not user-authored content). Used by install/
// uninstall to tell roborepo-owned files from genuine user files.
export function isRenderedRulesOutput(filePath) {
  try {
    const stat = fs.lstatSync(filePath);
    if (stat.isSymbolicLink()) return false;
    return hasRenderedRules(fs.readFileSync(filePath, "utf8"));
  } catch {
    return false;
  }
}

export function hasRenderedRules(text) {
  return text.startsWith(RENDER_HEADER) || hasCompleteManagedBlock(text, CODE_STYLE_BLOCK);
}

function renderContent(harness, enabledIds) {
  const catalog = loadPackageCatalog();
  const parts = [];

  // Header matches render-rules.sh so the format is recognizable.
  parts.push(RENDER_HEADER);
  parts.push("");
  parts.push("Generated from `globals/system/rules/`: the `shared/` fragments, `capabilities/<capability>/` for each capability the harness declares, then its own `<harness>/` fragments.");
  parts.push("Enabled packages are appended. Run `roborepo update` to refresh.");
  parts.push("");

  for (const dir of ruleDirsFor(harness)) {
    const absDir = path.join(repoRoot, dir);
    if (!fs.existsSync(absDir)) continue;
    for (const file of fs.readdirSync(absDir).filter((f) => f.endsWith(".md")).sort()) {
      const content = fs.readFileSync(path.join(absDir, file), "utf8");
      parts.push("");
      parts.push(squashBlankLines(content).trimEnd());
      parts.push("");
    }
  }

  for (const pkg of catalog) {
    if (!enabledIds.includes(pkg.id)) continue;
    for (const comp of pkg.components) {
      if (comp.type !== "rules") continue;
      if (comp.harness && comp.harness !== harness) continue;
      const content = fs.readFileSync(path.join(repoRoot, comp.source), "utf8");
      parts.push("");
      parts.push(squashBlankLines(content).trimEnd());
      parts.push("");
    }
  }

  return squashBlankLines(parts.join("\n")).trimEnd() + "\n";
}

// Read-only preview helpers for the /agents web page. Render the same fragments renderContent uses,
// but return the text instead of writing it. enabledIds defaults to the live registry so the preview
// matches what's actually rendered into the home rules.
function readFragmentDir(dir) {
  const absDir = path.join(repoRoot, dir);
  if (!fs.existsSync(absDir)) return "";
  const parts = [];
  for (const file of fs.readdirSync(absDir).filter((f) => f.endsWith(".md")).sort()) {
    parts.push(squashBlankLines(fs.readFileSync(path.join(absDir, file), "utf8")).trimEnd());
  }
  return parts.join("\n\n");
}

// Full rendered home-rules text for one harness (shared + harness fragments + enabled package rules).
export function renderRulesPreview(harness, enabledIds = effectiveEnabledIds(loadPackageCatalog())) {
  return renderContent(harness, enabledIds);
}

// Just the harness-agnostic shared fragments (globals/system/rules/shared), no harness-specific rules or
// package rules — the "Globals" section shows this as the baseline every harness gets.
export function renderSharedRulesPreview() {
  return readFragmentDir(SHARED_RULES_DIR);
}

// One harness's rules beyond the shared ones: its declared capabilities' fragments, then its own.
// `sources` names the directories the text came from.
export function renderHarnessRulesPreview(manifest) {
  const sources = harnessRuleDirs(manifest);
  return { text: sources.map(readFragmentDir).filter(Boolean).join("\n\n"), sources };
}

export function renderEnabledPackageRulesPreview(enabledIds) {
  const catalog = loadPackageCatalog();
  if (enabledIds === undefined) enabledIds = effectiveEnabledIds(catalog);
  const parts = [];
  for (const pkg of catalog) {
    if (!enabledIds.includes(pkg.id)) continue;
    for (const comp of pkg.components) {
      if (comp.type !== "rules") continue;
      const content = fs.readFileSync(path.join(repoRoot, comp.source), "utf8").trimEnd();
      parts.push(`## ${pkg.label} (${pkg.id})\n\n${content}`);
    }
  }
  return squashBlankLines(parts.join("\n\n")).trimEnd();
}

function beginMarker(name) {
  return `<!-- BEGIN managed:${name} -->`;
}

function endMarker(name) {
  return `<!-- END managed:${name} -->`;
}

function markerCounts(text, name) {
  const begin = beginMarker(name);
  const end = endMarker(name);
  return {
    begin,
    end,
    begins: text.split(begin).length - 1,
    ends: text.split(end).length - 1,
  };
}

function hasCompleteManagedBlock(text, name) {
  const counts = markerCounts(text, name);
  if (counts.begins !== 1 || counts.ends !== 1) return false;
  const beginAt = text.indexOf(counts.begin);
  const endAt = text.indexOf(counts.end);
  return beginAt >= 0 && endAt > beginAt;
}

function assertManageableBlock(text, name, filePath) {
  const counts = markerCounts(text, name);
  if (counts.begins === 0 && counts.ends === 0) return counts;
  if (counts.begins === 1 && counts.ends === 1 && text.indexOf(counts.end) > text.indexOf(counts.begin)) return counts;
  throw new Error([
    `Found an incomplete Roborepo managed block in ${path.basename(filePath)}.`,
    "",
    "I cannot safely determine which content is Roborepo-owned and which content is user-owned.",
    "",
    "Please edit the file manually, then rerun the installer.",
  ].join("\n"));
}

function blockText(name, content) {
  return `${beginMarker(name)}\n${content.trimEnd()}\n${endMarker(name)}\n`;
}

function replaceManagedBlockText(existing, name, content, filePath) {
  const counts = assertManageableBlock(existing, name, filePath);
  const nextBlock = blockText(name, content);
  if (counts.begins === 0) {
    const rest = existing.replace(/^\n+/, "");
    return rest.trim().length > 0 ? `${nextBlock}\n${rest}` : nextBlock;
  }
  const start = existing.indexOf(counts.begin);
  const end = existing.indexOf(counts.end, start);
  let after = end + counts.end.length;
  if (existing[after] === "\r" && existing[after + 1] === "\n") after += 2;
  else if (existing[after] === "\n") after += 1;
  return `${existing.slice(0, start)}${nextBlock}${existing.slice(after)}`.replace(/\n{3,}/g, "\n\n");
}

function removeManagedBlockText(existing, name, filePath) {
  const counts = assertManageableBlock(existing, name, filePath);
  if (counts.begins === 0) return existing;
  const start = existing.indexOf(counts.begin);
  const end = existing.indexOf(counts.end, start);
  let after = end + counts.end.length;
  if (existing[after] === "\r" && existing[after + 1] === "\n") after += 2;
  else if (existing[after] === "\n") after += 1;
  return `${existing.slice(0, start)}${existing.slice(after)}`.replace(/^\n+/, "").replace(/\n{3,}/g, "\n\n");
}

function readText(filePath) {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return "";
  }
}

function writeText(filePath, text, dryRun, label = "write") {
  if (dryRun) {
    console.log(`[dry-run] would ${label}: ${filePath}`);
    return;
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, text);
  recordConfigWrite(filePath);
  console.log(`${label}: ${filePath}`);
}

function writeManagedBlock(filePath, name, content, dryRun) {
  const next = replaceManagedBlockText(readText(filePath), name, content, filePath);
  writeText(filePath, next, dryRun, "render");
}

function writeRulesBlock(filePath, content, dryRun) {
  const next = replaceManagedBlockText(readText(filePath), CODE_STYLE_BLOCK, content, filePath);
  writeText(filePath, next, dryRun, "render");
}

function removeManagedBlock(filePath, name, dryRun) {
  if (!fs.existsSync(filePath)) return;
  const current = readText(filePath);
  const next = removeManagedBlockText(current, name, filePath);
  if (next === current) return;
  if (next.trim().length === 0) {
    if (dryRun) {
      console.log(`[dry-run] would remove: ${filePath}`);
      return;
    }
    fs.unlinkSync(filePath);
    console.log(`remove: ${filePath}`);
    return;
  }
  writeText(filePath, next, dryRun, "remove managed block");
}

// Write rendered home rules for one or all harnesses:
//   - Unlinks a home rules file that is a symlink into the checkout, so the render never writes
//     through it into repo source.
//   - Writes rules inline inside managed blocks.
//   - Mirrors into a provider's declared "rulesOverride" path too, when that path exists on disk
//     and the provider declares one (currently Codex's AGENTS.override.md; a provider that doesn't
//     declare "rulesOverride" — e.g. Claude — is skipped entirely, no per-harness branch needed).
// Skips harnesses whose home dir does not exist (harness not installed on this machine).
export function renderHomeRules({ dryRun = false, harness: targetHarness } = {}) {
  if (!dryRun) ensureEnabledPackagesRegistry();
  const enabledIds = effectiveEnabledIds(loadPackageCatalog());
  const harnesses = targetHarness ? [targetHarness] : knownHarnessIds();

  for (const harness of harnesses) {
    const homeFile = homeRulesPath(harness);
    const homeDir = path.dirname(homeFile);
    if (!fs.existsSync(homeDir) || runsUnsupportedVersion(getHarnessProvider(harness).manifest)) continue;

    // Never write through a symlink into the checkout.
    let linkTarget = null;
    try { linkTarget = fs.lstatSync(homeFile).isSymbolicLink() ? fs.readlinkSync(homeFile) : null; } catch {}
    if (linkTarget) {
      const resolved = path.resolve(path.dirname(homeFile), linkTarget);
      if (resolved === repoRoot || resolved.startsWith(`${repoRoot}${path.sep}`)) {
        if (dryRun) {
          console.log(`[dry-run] would cleanup symlink into checkout: ${homeFile}`);
        } else {
          fs.unlinkSync(homeFile);
          console.log(`cleanup: ${homeFile}`);
        }
      }
    }

    const content = renderContent(harness, enabledIds);
    writeRulesBlock(homeFile, content, dryRun);
    if (hasHarnessPath(getHarnessProvider(harness).manifest, "rulesOverride")) {
      const overrideFile = resolveHarnessPath(getHarnessProvider(harness).manifest, "rulesOverride");
      if (fs.existsSync(overrideFile)) {
        writeManagedBlock(overrideFile, CODE_STYLE_BLOCK, content, dryRun);
      }
    }
  }
}

export function removeHomeRules({ dryRun = false, harness: targetHarness } = {}) {
  const harnesses = targetHarness ? [targetHarness] : knownHarnessIds();
  for (const harness of harnesses) {
    const homeFile = homeRulesPath(harness);
    removeManagedBlock(homeFile, CODE_STYLE_BLOCK, dryRun);
    if (hasHarnessPath(getHarnessProvider(harness).manifest, "rulesOverride")) {
      removeManagedBlock(resolveHarnessPath(getHarnessProvider(harness).manifest, "rulesOverride"), CODE_STYLE_BLOCK, dryRun);
    }
  }
}

// Check whether present home rules files match the current render (base + enabled registry).
// Returns true if all present harnesses are current. Prints ok/fail lines to stdout/stderr.
export function checkHomeRules({ quiet = false } = {}) {
  const enabledIds = effectiveEnabledIds(loadPackageCatalog());
  let ok = true;
  for (const harness of knownHarnessIds()) {
    const homeFile = homeRulesPath(harness);
    if (!fs.existsSync(path.dirname(homeFile)) || runsUnsupportedVersion(getHarnessProvider(harness).manifest)) continue;
    if (!fs.existsSync(homeFile)) {
      console.error(`fail: ${homeFile} missing`);
      ok = false;
      continue;
    }
    const expected = renderContent(harness, enabledIds);
    const actual = fs.readFileSync(homeFile, "utf8");
    const matches = actual.includes(blockText(CODE_STYLE_BLOCK, expected).trimEnd());
    if (matches) {
      if (!quiet) console.log(`ok: ${homeFile}`);
    } else {
      console.error(`fail: ${homeFile} out of date (run roborepo update to refresh)`);
      ok = false;
    }
    if (hasHarnessPath(getHarnessProvider(harness).manifest, "rulesOverride")) {
      const overrideFile = resolveHarnessPath(getHarnessProvider(harness).manifest, "rulesOverride");
      if (fs.existsSync(overrideFile)) {
        const override = fs.readFileSync(overrideFile, "utf8");
        if (!override.includes(blockText(CODE_STYLE_BLOCK, expected).trimEnd())) {
          console.error(`fail: ${overrideFile} out of date (run roborepo update to refresh)`);
          ok = false;
        } else if (!quiet) {
          console.log(`ok: ${overrideFile}`);
        }
      }
    }
  }
  return ok;
}

export function renderedRulesMatches(harness, filePath) {
  try {
    const enabledIds = effectiveEnabledIds(loadPackageCatalog());
    const expected = renderContent(harness, enabledIds);
    const actual = fs.readFileSync(filePath, "utf8");
    return actual.includes(blockText(CODE_STYLE_BLOCK, expected).trimEnd());
  } catch {
    return false;
  }
}

// --------------------------------------------------------------------------- CLI entry

if (isMainModule(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log(`usage: rules-render.mjs [<${knownHarnessIds().join("|")}>] [--dry-run]
       rules-render.mjs --check [--quiet]
       rules-render.mjs [<harness>] --remove-managed [--dry-run]
       rules-render.mjs <harness> --matches <file>

Renders home rules (CLAUDE.md/AGENTS.md/...) from globals/system/rules fragments for one harness,
or every known harness when none is given.`);
    process.exit(0);
  }
  const dryRun = args.includes("--dry-run");
  const checkMode = args.includes("--check") || args.includes("check");
  const harness = args.find((a) => knownHarnessIds().includes(a));
  if (checkMode) {
    process.exit(checkHomeRules({ quiet: args.includes("--quiet") }) ? 0 : 1);
  } else if (args.includes("--remove-managed")) {
    removeHomeRules({ dryRun, harness });
  } else if (args.includes("--matches")) {
    const file = args[args.indexOf("--matches") + 1];
    if (!harness || !file) {
      console.error(`usage: rules-render.mjs <${knownHarnessIds().join("|")}> --matches <file>`);
      process.exit(2);
    }
    process.exit(renderedRulesMatches(harness, file) ? 0 : 1);
  } else {
    renderHomeRules({ dryRun, harness });
  }
}
