#!/usr/bin/env node
// Checks scripts/cli/root-config-merge.mjs: the CLI entry (harness, repo, local, out) end to end,
// then mergeClaudeSettings / mergeCodexConfig / mergeRootConfig directly for the edge cases.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mergeClaudeSettings, mergeCodexConfig, mergeRootConfig } from "../cli/root-config-merge.mjs";

const mergeScript = fileURLToPath(new URL("../cli/root-config-merge.mjs", import.meta.url));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-root-config-merge-"));
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));
const repo = path.join(tmp, "repo.toml");
const local = path.join(tmp, "local.toml");
const out = path.join(tmp, "out.toml");
const claudeRepo = path.join(tmp, "repo.json");
const claudeLocal = path.join(tmp, "local.json");
const claudeOut = path.join(tmp, "out.json");

fs.writeFileSync(repo, [
  'model = "repo-model"',
  'approval_policy = "on-request"',
  "",
  "[profiles.personal]",
  'model = "repo-profile"',
  'effort = "medium"',
  "",
  "[mcp_servers.repo]",
  'command = "repo"',
  "",
].join("\n"));

fs.writeFileSync(local, [
  'model = "local-model"',
  "# keep this comment with custom_top",
  'custom_top = "keep-me"',
  "",
  "[profiles.personal]",
  'model = "local-profile"',
  'extra = "keep-profile-key"',
  "",
  "[mcp_servers.personal]",
  'command = "personal"',
  'args = ["--flag", "[bracketed]"]',
  "",
].join("\n"));

const result = spawnSync(process.execPath, [
  mergeScript,
  "codex",
  repo,
  local,
  out,
], { encoding: "utf8" });

assert.equal(result.status, 0, result.stderr);
const merged = fs.readFileSync(out, "utf8");
assert.match(merged, /model = "local-model"/, "local top-level conflict wins");
assert.match(merged, /custom_top = "keep-me"/, "local top-level key is preserved");
assert.match(merged, /\[profiles\.personal\][\s\S]*model = "local-profile"/, "local same-table conflict wins");
assert.match(merged, /extra = "keep-profile-key"/, "local same-table key is preserved");
assert.match(merged, /\[mcp_servers\.personal\]/, "local-only table is preserved");
assert.match(merged, /\[mcp_servers\.repo\]/, "repo-only table is preserved");
assert.match(merged, /args = \["--flag", "\[bracketed\]"\]/, "array values with brackets survive intact");
assert.match(
  merged,
  /# keep this comment with custom_top\ncustom_top = "keep-me"/,
  "local comment stays attached to the key it documents",
);

fs.writeFileSync(claudeRepo, JSON.stringify({ permissions: { allow: ["Read"] } }, null, 2));
fs.writeFileSync(claudeLocal, JSON.stringify({ model: "opus", hooks: { Stop: [] } }, null, 2));
const claudeResult = spawnSync(process.execPath, [
  mergeScript,
  "claude",
  claudeRepo,
  claudeLocal,
  claudeOut,
], { encoding: "utf8" });
assert.equal(claudeResult.status, 0, claudeResult.stderr);
const claudeMerged = JSON.parse(fs.readFileSync(claudeOut, "utf8"));
assert.equal(claudeMerged.model, undefined, "Claude root config merge must not preserve global model");
assert.deepEqual(claudeMerged.hooks, { Stop: [] }, "Claude root config merge still preserves other local settings");

// An install from before a GIT_CONFIG pair existed already holds COUNT "1". The merge keeps local
// scalars, but COUNT must follow the pairs the result holds or Git ignores the new include.path.
const include = "~/.roborepo/package-runtime/github-agent-identity/gitconfig";
const runMerge = (harness, repoText, localText, ext) => {
  const [r, l, o] = ["repo", "local", "out"].map((name) => path.join(tmp, `count-${name}.${ext}`));
  fs.writeFileSync(r, repoText);
  fs.writeFileSync(l, localText);
  const run = spawnSync(process.execPath, [mergeScript, harness, r, l, o], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  return fs.readFileSync(o, "utf8");
};

const claudeCountMerged = JSON.parse(runMerge("claude",
  JSON.stringify({ env: { GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_0: "core.hooksPath", GIT_CONFIG_VALUE_0: "~/.claude/git-hooks", GIT_CONFIG_KEY_1: "include.path", GIT_CONFIG_VALUE_1: include } }),
  JSON.stringify({ env: { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.hooksPath", GIT_CONFIG_VALUE_0: "~/.claude/git-hooks", KEEP: "yes" } }),
  "json"));
assert.equal(claudeCountMerged.env.GIT_CONFIG_COUNT, "2", "Claude: an existing COUNT of 1 grows to cover the new include pair");
assert.equal(claudeCountMerged.env.GIT_CONFIG_VALUE_1, include);
assert.equal(claudeCountMerged.env.KEEP, "yes", "Claude: other local env keys survive");

const claudeOwnPair = JSON.parse(runMerge("claude",
  JSON.stringify({ env: { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.hooksPath", GIT_CONFIG_VALUE_0: "h" } }),
  JSON.stringify({ env: { GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_0: "core.hooksPath", GIT_CONFIG_VALUE_0: "h", GIT_CONFIG_KEY_1: "user.name", GIT_CONFIG_VALUE_1: "me" } }),
  "json"));
assert.equal(claudeOwnPair.env.GIT_CONFIG_COUNT, "2", "Claude: a pair the user added keeps counting");

const codexRepoEnv = [
  "[shell_environment_policy.set]",
  'GIT_CONFIG_COUNT = "2"',
  'GIT_CONFIG_KEY_0 = "core.hooksPath"',
  'GIT_CONFIG_VALUE_0 = "~/.codex/git-hooks"',
  'GIT_CONFIG_KEY_1 = "include.path"',
  `GIT_CONFIG_VALUE_1 = "${include}"`,
  "",
].join("\n");
const codexLocalEnv = [
  "[shell_environment_policy.set]",
  'GIT_CONFIG_COUNT = "1"',
  'GIT_CONFIG_KEY_0 = "core.hooksPath"',
  'GIT_CONFIG_VALUE_0 = "~/.codex/git-hooks"',
  'KEEP = "yes"',
  "",
].join("\n");
const codexCountMerged = runMerge("codex", codexRepoEnv, codexLocalEnv, "toml");
assert.match(codexCountMerged, /^GIT_CONFIG_COUNT = "2"$/m, "Codex: an existing COUNT of 1 grows to cover the new include pair");
assert.equal(codexCountMerged.match(/GIT_CONFIG_COUNT/g).length, 1, "Codex: COUNT is written once");
assert.match(codexCountMerged, /^KEEP = "yes"$/m, "Codex: other local env keys survive");

// A count written as a multiline string is replaced as a whole statement.
const codexMultilineCount = runMerge("codex", codexRepoEnv, codexLocalEnv.replace('GIT_CONFIG_COUNT = "1"', 'GIT_CONFIG_COUNT = """\n1"""'), "toml");
assert.match(codexMultilineCount, /^GIT_CONFIG_COUNT = "2"$/m, "Codex: a multiline count is rewritten");
assert.doesNotMatch(codexMultilineCount, /^1"""$/m, "Codex: no line of the old multiline count is left behind");

// --- In-process edge cases ---

// Claude: permission lists union and dedupe (repo order first); repo-only and local-only fields
// and hook events all survive; invalid repo JSON is treated as empty rather than thrown.
{
  const merged = JSON.parse(mergeClaudeSettings(
    JSON.stringify({ statusLine: { type: "command", command: "foo" }, permissions: { allow: ["a", "b"] } }),
    JSON.stringify({ permissions: { allow: ["b", "c"] }, customField: true }),
  ));
  assert.deepEqual(merged.permissions.allow, ["a", "b", "c"], "claude permissions.allow must union and dedupe, repo order first");
  assert.equal(merged.customField, true, "claude merge must keep a local-only field");
  assert.equal(merged.statusLine.command, "foo", "claude merge must keep a repo-only field");
}
{
  const merged = JSON.parse(mergeClaudeSettings(
    JSON.stringify({ permissions: { allow: [], deny: ["rm -rf"] } }),
    JSON.stringify({ permissions: { deny: ["rm -rf", "curl"] } }),
  ));
  assert.deepEqual(merged.permissions.deny, ["rm -rf", "curl"], "claude permissions.deny must union and dedupe");
}
{
  const merged = JSON.parse(mergeClaudeSettings(
    JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ command: "a" }] }] } }),
    JSON.stringify({ hooks: { PostToolUse: [{ matcher: "*", hooks: [{ command: "b" }] }] } }),
  ));
  assert.ok(merged.hooks.PreToolUse, "claude merge must keep a repo-only hook event");
  assert.ok(merged.hooks.PostToolUse, "claude merge must keep a local-only hook event");
}
assert.deepEqual(JSON.parse(mergeClaudeSettings("not json", "{}")), {}, "claude merge must tolerate invalid repo JSON by treating it as empty, not throw");

// Codex: for a key in both files the repo's preceding comment stays and the local comment is
// dropped; only the local value wins. (A local-only key keeps its own comment, checked above.)
{
  const merged = mergeCodexConfig("[tool]\n# explains foo\nfoo = 1\n", "[tool]\n# user's own note about foo\nfoo = 2\n");
  assert.match(merged, /# explains foo\nfoo = 2/, "codex merge keeps the repo's comment above a key that exists in both, using the local value");
  assert.doesNotMatch(merged, /user's own note/, "codex merge drops the local comment when the same key also exists in repo");
}

// Codex: a repo-only section whose value contains brackets is not truncated (the local-only case
// is checked above).
assert.match(
  mergeCodexConfig("[mcp_servers.foo]\ncommand = \"echo\"\nargs = [\"--foo\", \"--bar\"]\n", ""),
  /args = \["--foo", "--bar"\]/,
  "codex merge must not truncate a repo section whose value contains literal brackets",
);

// Codex: values are indivisible even when the next key overrides a baseline entry.
const multilineNotify = 'notify = [\n  "node",\n  "/tmp/notify.js",\n]\n';
const multilineMerged = mergeCodexConfig('model = "baseline"\n[features]\nhooks = true\n', `${multilineNotify}model = "local"\n`);
assert.ok(multilineMerged.includes(multilineNotify), "a multiline local-only array stays whole before another key");
const multilineOverride = 'args = [\n  "[not a table]", # ] in a comment\n  "--local",\n]\n';
assert.ok(mergeCodexConfig('[tool]\nargs = [\n "--baseline",\n]\nnext = true\n', `[tool]\n${multilineOverride}next = false\n`).includes(multilineOverride),
  "a multiline override replaces the entire baseline value");
const twoArrays = ['a."b c".d = [\n  1,\n]', 'e."f g".h = [\n  2,\n]'];
const arraysMerged = mergeCodexConfig('model = "baseline"\n', `${twoArrays[0]}\nmodel = "local"\n${twoArrays[1]}\n`);
assert.ok(twoArrays.every((array) => arraysMerged.includes(array)), "two multiline values under keys with quoted parts both stay whole");
const instructions = 'developer_instructions = """\n[features]\nexample = true\n\n\nkeep blank lines\n"""\n';
assert.ok(mergeCodexConfig('model = "baseline"\n[features]\nhooks = true\n', `${instructions}model = "local"\n`).includes(instructions),
  "table-like content and blank lines inside multiline strings survive");
assert.throws(() => mergeCodexConfig('model = "baseline"\n', 'notify = [\n "unfinished"\n'), /unterminated TOML value/,
  "an incomplete local value fails before a caller can write the merge");

// mergeRootConfig dispatches by harness id, and an unknown id throws instead of silently merging
// as Claude (the old dispatch was a bare `harness === "codex" ? codex : claude` ternary).
assert.equal(mergeRootConfig("codex", "[a]\nx=1\n", ""), mergeCodexConfig("[a]\nx=1\n", ""), "mergeRootConfig('codex', ...) must dispatch to mergeCodexConfig");
assert.equal(mergeRootConfig("claude", "{}", "{}"), mergeClaudeSettings("{}", "{}"), "mergeRootConfig('claude', ...) must dispatch to mergeClaudeSettings");
assert.throws(() => mergeRootConfig("nonexistent-harness", "{}", "{}"), /unsupported harness: nonexistent-harness/, "an unknown harness must throw, not silently fall through to the Claude merge path");

console.log("root-config-merge ok");
