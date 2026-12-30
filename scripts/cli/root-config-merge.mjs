import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isMainModule } from "./roots.mjs";
import { PERMISSION_BLOCK_BEGIN, PERMISSION_BLOCK_END, ownedTable } from "../harnesses/permissions-render.mjs";

function isPlainObject(value) {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function uniqueByJson(values) {
  const seen = new Set();
  const out = [];
  for (const value of values) {
    const key = JSON.stringify(value);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
  }
  return out;
}

function mergeArrays(repo, local, path = []) {
  const key = path[path.length - 1];
  if (key === "allow" || key === "deny") {
    return uniqueByJson([...(repo || []), ...(local || [])]);
  }
  return uniqueByJson([...(repo || []), ...(local || [])]);
}

function mergeObjects(repo, local, path = []) {
  const out = { ...(repo || {}) };
  for (const [key, localValue] of Object.entries(local || {})) {
    const repoValue = out[key];
    if (Array.isArray(repoValue) && Array.isArray(localValue)) {
      out[key] = mergeArrays(repoValue, localValue, path.concat(key));
      continue;
    }
    if (isPlainObject(repoValue) && isPlainObject(localValue)) {
      out[key] = mergeObjects(repoValue, localValue, path.concat(key));
      continue;
    }
    if (repoValue === undefined) {
      out[key] = localValue;
      continue;
    }
    out[key] = localValue;
  }
  return out;
}

// Path-scoped Claude rules render as `Tool(//absolute/glob)`, so the repo baseline
// (generated/claude/settings.json) has to bake in SOME home — and it deliberately bakes in a
// placeholder (`/Users/you`) so a fake-HOME test run cannot rewrite the tracked file. This merge is
// a union, which is right for rules a user added themselves but wrong for that placeholder: it
// would copy a rule naming someone else's home into every real machine, permanently, since no later
// union can remove it.
//
// A rule naming a home directory that is not this machine's home can never match anything here, so
// dropping it is always safe and never discards a user's own working rule. Scratch scopes (/tmp,
// /private/var/folders) name no home and are untouched, as is every non-path rule (Bash(...), mcp__*).
//
// This is the counterpart to the live render, which replaces `permissions` wholesale and so already
// self-heals; without this, install/apply would re-inject the placeholder right after.
const HOME_SCOPED_RULE = /^\w+\(\/\/(.+)\)$/;

function homePrefixOf(absPath) {
  const normalized = absPath.startsWith("/") ? absPath : `/${absPath}`;
  const parts = normalized.split("/").filter(Boolean);
  if (parts.length < 2) return null;
  const root = `/${parts[0]}`;
  if (root !== "/Users" && root !== "/home") return null;
  return `/${parts[0]}/${parts[1]}`;
}

function dropForeignHomeRules(rules, home = os.homedir()) {
  return rules.filter((rule) => {
    if (typeof rule !== "string") return true;
    const match = HOME_SCOPED_RULE.exec(rule);
    if (!match) return true;
    const prefix = homePrefixOf(match[1]);
    return prefix === null || prefix === home;
  });
}

// Git reads exactly GIT_CONFIG_COUNT of the GIT_CONFIG_KEY_n / GIT_CONFIG_VALUE_n pairs. The merge
// keeps a local scalar over the repo's, so a COUNT written before a new pair existed would beat the
// baseline's larger COUNT while the new pair itself is still copied in, and Git would silently ignore
// it. The count is therefore derived from the pairs the merged result actually holds: every pair from
// index 0 up to the first index missing its key or its value.
const GIT_CONFIG_COUNT = "GIT_CONFIG_COUNT";

function gitConfigPairCount(has) {
  let count = 0;
  while (has(`GIT_CONFIG_KEY_${count}`) && has(`GIT_CONFIG_VALUE_${count}`)) count += 1;
  return count;
}

function reconcileGitConfigCount(env) {
  if (!isPlainObject(env)) return;
  const count = gitConfigPairCount((name) => typeof env[name] === "string");
  if (count === 0 && env[GIT_CONFIG_COUNT] === undefined) return;
  env[GIT_CONFIG_COUNT] = String(count);
}

export function mergeClaudeSettings(repoText, localText) {
  let repo = {};
  let local = {};
  try { repo = JSON.parse(repoText || "{}"); } catch {}
  try { local = JSON.parse(localText || "{}"); } catch {}

  const merged = mergeObjects(repo, local);
  if (local.hooks && isPlainObject(local.hooks) && isPlainObject(repo.hooks)) {
    merged.hooks = mergeObjects(repo.hooks, local.hooks);
  }
  if (local.permissions && isPlainObject(local.permissions) && isPlainObject(repo.permissions)) {
    merged.permissions = mergeObjects(repo.permissions, local.permissions);
    for (const key of ["allow", "deny"]) {
      if (Array.isArray(repo.permissions[key]) || Array.isArray(local.permissions[key])) {
        merged.permissions[key] = uniqueByJson([...(repo.permissions[key] || []), ...(local.permissions[key] || [])]);
      }
    }
  }
  // Applied to the RESULT, not inside the union branch above: a fresh home has no `permissions` of
  // its own, so it skips that branch entirely and takes the baseline verbatim — which is precisely
  // the first-install case that must not inherit the placeholder home.
  if (isPlainObject(merged.permissions)) {
    for (const key of ["allow", "deny", "ask"]) {
      if (Array.isArray(merged.permissions[key])) {
        merged.permissions[key] = dropForeignHomeRules(merged.permissions[key]);
      }
    }
  }
  if (local.enabledPlugins && isPlainObject(local.enabledPlugins) && isPlainObject(repo.enabledPlugins)) {
    merged.enabledPlugins = mergeObjects(repo.enabledPlugins, local.enabledPlugins);
  }
  if (local.extraKnownMarketplaces && isPlainObject(local.extraKnownMarketplaces) && isPlainObject(repo.extraKnownMarketplaces)) {
    merged.extraKnownMarketplaces = mergeObjects(repo.extraKnownMarketplaces, local.extraKnownMarketplaces);
  }
  delete merged.model;
  reconcileGitConfigCount(merged.env);

  return `${JSON.stringify(merged, null, 2)}\n`;
}

function tomlHeader(line) {
  const match = line.trim().match(/^(\[\[?.+?\]\]?)\s*(?:#.*)?$/);
  return match?.[1] ?? null;
}

function tomlKey(line) {
  const match = line.match(/^\s*([A-Za-z0-9_.-]+|"[^"]+"|'[^']+')\s*=/);
  return match?.[1] ?? null;
}

function extractTomlBlocks(text) {
  const lines = String(text || "").split(/\r?\n/);
  const blocks = [];
  let current = [];
  const flush = () => {
    if (current.length) {
      blocks.push(current.join("\n").trimEnd());
    }
    current = [];
  };

  for (const line of lines) {
    if (/^\[[^\]]+\]$/.test(line)) {
      flush();
      current.push(line);
      continue;
    }
    if (current.length) {
      current.push(line);
    }
  }
  flush();
  return blocks;
}

function splitTomlSections(text) {
  const sections = [];
  let current = { header: null, lines: [] };

  for (const entry of tomlStatements(String(text || "").split(/\r?\n/))) {
    const header = entry.key ? null : tomlHeader(entry.lines[0]);
    if (header) {
      sections.push(current);
      current = { header, lines: entry.lines };
      continue;
    }
    current.lines.push(...entry.lines);
  }
  sections.push(current);
  return sections.map((section) => ({
    ...section,
    lines: section.lines.filter((line, index, lines) => index < lines.length - 1 || line !== ""),
  }));
}

function mergeTomlSection(repoSection, localSection) {
  if (!localSection) return repoSection.lines;

  // Track each local key's complete value plus the comment/blank lines that immediately preceded
  // it, so a user's hand-written comment stays attached to the key it documents when we re-emit
  // local-only keys. Trailing comments with no following key are kept as loose extras.
  const localByKey = new Map();
  const pending = [];
  const localExtras = [];
  for (const { key, lines } of tomlStatements(localSection.lines.slice(localSection.header ? 1 : 0))) {
    if (key) {
      // A key the user added above the generated block repeats one inside it; theirs comes first.
      if (!localByKey.has(key)) localByKey.set(key, { lines, comments: pending.slice() });
      pending.length = 0;
    } else {
      pending.push(...lines);
    }
  }
  for (const line of pending) {
    if (line.trim()) localExtras.push(line);
  }

  const seen = new Set();
  const merged = [];
  for (const { key, lines } of tomlStatements(repoSection.lines)) {
    if (key && localByKey.has(key)) {
      merged.push(...localByKey.get(key).lines);
      seen.add(key);
    } else {
      merged.push(...lines);
      if (key) seen.add(key);
    }
  }

  for (const [key, entry] of localByKey) {
    if (seen.has(key)) continue;
    merged.push(...entry.comments, ...entry.lines);
  }
  for (const line of localExtras) {
    if (!merged.includes(line)) merged.push(line);
  }
  return merged;
}

// The table Codex takes its agent shells' environment from; see reconcileGitConfigCount.
const CODEX_AGENT_ENV_TABLE = "[shell_environment_policy.set]";

function unquoteTomlKey(key) {
  return key && /^(["']).*\1$/.test(key) ? key.slice(1, -1) : key;
}

function reconcileTomlGitConfigCount(lines) {
  const keys = new Set();
  for (const { key } of tomlStatements(lines)) if (key) keys.add(unquoteTomlKey(key));
  const count = gitConfigPairCount((name) => keys.has(name));
  if (count === 0 && !keys.has(GIT_CONFIG_COUNT)) return lines;
  // Replace the whole statement, so a count written as a multiline string leaves no stray lines.
  return tomlStatements(lines).flatMap(({ key, lines: statement }) => (unquoteTomlKey(key) === GIT_CONFIG_COUNT
    ? [statement[0].replace(/=.*$/, `= "${count}"`)]
    : statement));
}

export function mergeCodexConfig(repoText, localText) {
  const repoSections = splitTomlSections(repoText);
  const localSections = splitTomlSections(localText);
  const localByHeader = new Map(localSections.map((section) => [section.header, section]));
  const emitted = new Set();
  const out = [];

  for (const repoSection of repoSections) {
    const localSection = localByHeader.get(repoSection.header);
    emitted.add(repoSection.header);
    const lines = mergeTomlSection(repoSection, localSection);
    out.push(...(repoSection.header === CODEX_AGENT_ENV_TABLE ? reconcileTomlGitConfigCount(lines) : lines), "");
  }

  const regenerated = permissionBlockTables(localText);
  for (const localSection of localSections) {
    if (emitted.has(localSection.header) || regenerated.has(localSection.header)) continue;
    out.push(...localSection.lines, "");
  }

  const output = out.join("\n").trimEnd();
  return `${output}\n`;
}

// Tables the live file's generated permissions block owns. The permissions render rebuilds them after
// this merge, from the repo the update runs in, so a template without one (workspace roots, which are
// per-repo) must not make the merge keep the live copy as a user table: it would land below the block
// and the render would add a second, which Codex refuses as a duplicate table.
function permissionBlockTables(localText) {
  const start = localText.indexOf(PERMISSION_BLOCK_BEGIN);
  const finish = localText.indexOf(PERMISSION_BLOCK_END);
  if (start === -1 || finish < start) return new Set();
  return new Set(splitTomlSections(localText.slice(start, finish))
    .map((section) => section.header)
    .filter((header) => header && ownedTable(header.replace(/^\[+\s*|\s*\]+$|"/g, ""))));
}

// The reverse of mergeCodexConfig, for uninstall and `harness withdraw`: the config as it was before
// install (`original`, or null), without what the person changed or deleted since, plus every line of
// the current file RoboRepo would not have written. `ours` holds the texts RoboRepo renders for this
// file, and `applied` what it made of `original`. "" when nothing is left. withdrawJsonConfig
// (scripts/harnesses/config-withdraw.mjs) does the same for JSON.
export function withdrawCodexConfig(currentText, { ours, original = null, applied = "" }) {
  const owned = new Map();
  const ownedComments = new Set();
  for (const section of ours.flatMap((text) => splitTomlSections(text))) {
    const statements = owned.get(section.header) ?? new Set();
    for (const { key, lines } of tomlStatements(section.lines)) {
      if (key) statements.add(lines.join("\n").trim());
      else if (lines[0].trim().startsWith("#")) ownedComments.add(lines[0].trim());
    }
    owned.set(section.header, statements);
  }
  const kept = [];
  for (const section of splitTomlSections(withoutPermissionBlock(currentText))) {
    const body = tomlStatements(section.lines.slice(section.header ? 1 : 0))
      .filter(({ key, lines }) => (key ? !owned.get(section.header)?.has(lines.join("\n").trim()) : !ownedComments.has(lines[0].trim())))
      .flatMap(({ lines }) => lines);
    while (body.length && !body.at(-1).trim()) body.pop();
    while (body.length && !body[0].trim()) body.shift();
    // A table the person left empty stays; one that held only RoboRepo's keys goes with them.
    if (!body.length && (!section.header || owned.has(section.header))) continue;
    kept.push([...(section.header ? [section.lines[0]] : []), ...body].join("\n"));
  }
  const rest = kept.length ? `${kept.join("\n\n")}\n` : "";
  if (original === null) return rest;
  const still = followTomlEdits(original, applied, currentText);
  const result = rest && still.trim() ? mergeCodexConfig(still, rest) : rest || still;
  const squeeze = (text) => text.split(/\r?\n/).filter((line) => line.trim()).join("\n");
  return squeeze(result) === squeeze(original) ? original : result;
}

// `original` as the person has it now, wherever RoboRepo had left their line alone.
function followTomlEdits(original, applied, current) {
  const index = (text) => {
    const tables = new Map();
    for (const section of splitTomlSections(text)) {
      const statements = tables.get(section.header) ?? new Map();
      for (const { key, lines } of tomlStatements(section.lines)) if (key) statements.set(key, lines);
      tables.set(section.header, statements);
    }
    return tables;
  };
  const was = index(applied);
  const now = index(current);
  return splitTomlSections(original).flatMap((section) => {
    if (section.header && was.has(section.header) && !now.has(section.header)) return [];
    const lines = tomlStatements(section.lines).flatMap(({ key, lines: statement }) => {
      const left = key && was.get(section.header)?.get(key)?.join("\n").trim() === statement.join("\n").trim();
      return left ? now.get(section.header)?.get(key) ?? [] : statement;
    });
    return [lines.join("\n"), ""];
  }).join("\n");
}

function withoutPermissionBlock(text) {
  const start = text.indexOf(PERMISSION_BLOCK_BEGIN);
  const finish = text.indexOf(PERMISSION_BLOCK_END);
  return start === -1 || finish < start ? text : `${text.slice(0, start)}${text.slice(finish + PERMISSION_BLOCK_END.length)}`;
}

// Split at value boundaries, not physical lines. Brackets and table-looking lines inside quoted
// strings are data; comments cannot open or close an array. Refuse incomplete values before a
// caller writes anything. This is a lexical boundary check, not a general TOML schema validator.
function tomlStatements(lines) {
  const entries = [];
  let entry = null;
  let quote = null;
  const brackets = [];
  for (const line of lines) {
    entry ??= { key: tomlKey(line), lines: [] };
    entry.lines.push(line);
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (quote) {
        if (ch === "\\" && quote[0] === '"') { i += 1; continue; }
        if (line.startsWith(quote, i)) {
          const delimiter = quote;
          i += delimiter.length - 1;
          // A multiline closing delimiter may include one or two final quote characters.
          if (delimiter.length === 3) while (line[i + 1] === delimiter[0]) i += 1;
          quote = null;
        }
      } else if (ch === "#") break;
      else if (ch === '"' || ch === "'") {
        quote = line.startsWith(ch.repeat(3), i) ? ch.repeat(3) : ch;
        i += quote.length - 1;
      } else if (ch === "[" || ch === "{") brackets.push(ch);
      else if (ch === "]" || ch === "}") {
        if (brackets.pop() !== (ch === "]" ? "[" : "{")) throw new Error("unbalanced TOML value");
      }
    }
    if (quote?.length === 1) throw new Error("unterminated TOML value");
    if (!quote && brackets.length === 0) { entries.push(entry); entry = null; }
  }
  if (entry) throw new Error("unterminated TOML value");
  return entries;
}

export function mergeRootConfig(harness, repoText, localText) {
  if (harness === "codex") return mergeCodexConfig(repoText, localText);
  if (harness === "claude") return mergeClaudeSettings(repoText, localText);
  throw new Error(`unsupported harness: ${harness}`);
}

// Final content transform applied at write time, after merge. Lives here (not
// root-config-writes.mjs) alongside mergeClaudeSettings/mergeCodexConfig, and imports nothing
// beyond node builtins, so both root-config-writes.mjs and the Claude provider adapter
// (scripts/harnesses/claude/index.mjs) can depend on it without a cycle through paths.mjs's
// harness registry import.
export function normalizeRootConfigContent(harness, content) {
  if (harness !== "claude") return content;
  try {
    const settings = JSON.parse(content || "{}");
    delete settings.model;
    return `${JSON.stringify(settings, null, 2)}\n`;
  } catch {
    return content;
  }
}

// This block runs only as a standalone subprocess (scripts/install/install-lib.sh's
// export_user_config shells out to it as `node root-config-merge.mjs <harness> ...`) — never as an
// import, so it can safely load the provider registry here without the cycle every other export in
// this file avoids (registry.mjs's provider adapters import mergeClaudeSettings/mergeCodexConfig
// from this same file). Dispatches through the harness's own rootConfig.merge adapter instead of
// mergeRootConfig's hardcoded claude/codex branches, so any registered provider
// works here with no further changes. Wrapped in an async IIFE (not a bare top-level await) since
// Node's top-level-await support inside a conditional block left an unsettled-promise warning and
// a hung process in practice.
if (isMainModule(import.meta.url)) {
  const [harness, repoPath, localPath, outPath] = process.argv.slice(2);
  if (!harness || !repoPath || !localPath || !outPath) {
    console.error("usage: root-config-merge.mjs <harness> <repoPath> <localPath> <outPath>");
    process.exit(2);
  }

  (async () => {
    const { getHarnessProvider } = await import("../harnesses/registry.mjs");
    const repoText = fs.existsSync(repoPath) ? fs.readFileSync(repoPath, "utf8") : "";
    const localText = fs.existsSync(localPath) ? fs.readFileSync(localPath, "utf8") : "";
    const merged = getHarnessProvider(harness).adapters.rootConfig.merge(repoText, localText);

    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, merged);
  })();
}
