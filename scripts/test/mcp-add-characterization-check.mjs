#!/usr/bin/env node
// Characterizes scripts/cli/mcp.mjs's mcpAdd (the `roborepo mcp add` CLI path) through
// getHarnessProvider(id).adapters.mcp.addServer dispatch, for the real (non-dry-run) writes only:
// a Gemini-only add's on-disk mcpServers JSON (`--harness gemini` once silently did nothing) and a
// Claude-only add leaving the Codex config untouched. Dry-run text and --harness flag parsing
// (narrowing, repeats, missing value, unknown id) are covered by the "mcp add" section of
// scripts/test/test-cli.sh. Claude's real add shells to the actual `claude` CLI, so its success
// path is covered instead by harness-mcp-remove-characterization-check.mjs (removal) and
// mcp-claude-permission-check.mjs (the permission-grant side effect).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

// recordMcpServer (mcp.mjs) writes to MCP_SERVERS_PATH (dev-checkout mode) or
// workspaceMcpServersPath (package mode) -- MCP_SERVERS_PATH resolves under ROBOREPO_APP_ROOT, so
// without a fake app root a real (non-dry-run) `mcp add` run would record into THIS repo's
// tracked manifests/inventory/mcp-servers.json. Every test below must run against an isolated
// copied app root, never the real repoRoot.
import { makeAppRoot } from "./app-root-fixture.mjs";

// Local makeHome on purpose: this check also seeds a ~/.gemini root config, which the shared
// makeHome() does not.
function makeHome() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-mcp-add-char-"));
  fs.mkdirSync(path.join(tmp, ".claude"), { recursive: true });
  fs.writeFileSync(path.join(tmp, ".claude", "settings.json"), "{}");
  fs.mkdirSync(path.join(tmp, ".codex"), { recursive: true });
  fs.writeFileSync(path.join(tmp, ".codex", "config.toml"), "");
  fs.mkdirSync(path.join(tmp, ".gemini"), { recursive: true });
  fs.writeFileSync(path.join(tmp, ".gemini", "settings.json"), "{}");
  return tmp;
}

const appRoot = makeAppRoot();
const cli = path.join(appRoot, "scripts", "cli", "main.mjs");

function run(home, args) {
  const env = { ...process.env, HOME: home, ROBOREPO_APP_ROOT: appRoot, ROBOREPO_MODE: "development", ROBOREPO_STATE_ROOT: path.join(home, ".roborepo") };
  return spawnSync(process.execPath, [cli, "mcp", "add", ...args], { env, encoding: "utf8" });
}

// --- Real (non-dry-run), --harness gemini: writes mcpServers JSON, Claude/Codex configs untouched ---
{
  const home = makeHome();
  try {
    const claudeBefore = fs.readFileSync(path.join(home, ".claude", "settings.json"), "utf8");
    const codexBefore = fs.readFileSync(path.join(home, ".codex", "config.toml"), "utf8");
    const result = run(home, ["--harness", "gemini", "--name=char-test-gemini", "char-test-mcp"]);
    assert.equal(result.status, 0, `--harness gemini add should exit 0: ${result.stderr}`);
    assert.match(result.stdout, /gemini MCP added: char-test-gemini/, "--harness gemini prints the gemini add confirmation");

    const settings = JSON.parse(fs.readFileSync(path.join(home, ".gemini", "settings.json"), "utf8"));
    assert.deepEqual(settings.mcpServers["char-test-gemini"], { command: "uvx", args: ["char-test-mcp"] }, "Gemini's mcpServers entry matches the real `gemini mcp add` CLI's own output shape");

    assert.equal(fs.readFileSync(path.join(home, ".claude", "settings.json"), "utf8"), claudeBefore, "--harness gemini must never touch the Claude settings");
    assert.equal(fs.readFileSync(path.join(home, ".codex", "config.toml"), "utf8"), codexBefore, "--harness gemini must never touch the Codex config");

    // Re-running the same add must detect the existing entry, not duplicate or error.
    const again = run(home, ["--harness", "gemini", "--name=char-test-gemini", "char-test-mcp"]);
    assert.equal(again.status, 0, "re-adding the same gemini server should still exit 0");
    assert.match(again.stdout, /gemini MCP already present: char-test-gemini/, "re-adding an existing gemini server reports already-present, not a duplicate write");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

// --- Real (non-dry-run), --harness claude: Codex config.toml must be untouched ---
{
  const home = makeHome();
  try {
    const before = fs.readFileSync(path.join(home, ".codex", "config.toml"), "utf8");
    // --harness claude shells to the real `claude` binary, which may not exist in CI/sandboxed runs --
    // accept either a clean exit (claude present) or a spawn/exec failure (claude absent), but in
    // both cases Codex's config must be untouched, since --harness claude alone must never call
    // ensureCodexMcp.
    run(home, ["--harness", "claude", "--name=char-test-claude-only", "char-test-mcp"]);
    const after = fs.readFileSync(path.join(home, ".codex", "config.toml"), "utf8");
    assert.equal(after, before, "--harness claude must never touch the Codex config");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

fs.rmSync(appRoot, { recursive: true, force: true });
console.log("mcp-add-characterization-check: ok");
