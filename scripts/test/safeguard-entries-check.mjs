#!/usr/bin/env node
// Proves each safeguard hook entry fails closed, and the push guard core allows a verified push only
// where the harness routes its shells through the pre-push backstop.
//
// A Claude or Codex command hook that crashes or prints nothing lets the tool call through, so an
// entry whose core folder is missing, or whose core throws, must answer itself: `ask` on Claude,
// `deny` on Codex, which cannot ask.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const safeguards = path.join(repoRoot, "globals/system/safeguards");
const sources = {
  claudePush: path.join(repoRoot, "globals/system/hooks/claude/protected-branch-push.mjs"),
  codexPush: path.join(repoRoot, "globals/harnesses/codex/hooks/protected-branch-push.mjs"),
  codexIdentity: path.join(repoRoot, "globals/harnesses/codex/hooks/codex-shell-identity.mjs"),
  claudeWriteScope: path.join(repoRoot, "globals/harnesses/claude/hooks/repo-write-scope.mjs"),
};

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-safeguard-entries-")));
const env = {
  PATH: process.env.PATH,
  HOME: path.join(tmp, "user-home"),
  GIT_CONFIG_GLOBAL: path.join(tmp, "gitconfig"),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com",
  ROBOREPO_STATE_ROOT: path.join(tmp, "state"),
  ROBOREPO_GIT_HOOKS_DIR: path.join(repoRoot, "globals/system/git-hooks"),
};
fs.writeFileSync(env.GIT_CONFIG_GLOBAL, "");

function gitOk(cwd, ...args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env });
  assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
}

// A checkout on a feature branch whose push the guard would verify.
const remote = path.join(tmp, "remote.git");
const work = path.join(tmp, "work");
gitOk(tmp, "init", "-q", "--bare", "-b", "main", remote);
gitOk(tmp, "init", "-q", "-b", "main", work);
gitOk(work, "commit", "-q", "--allow-empty", "-m", "init");
gitOk(work, "remote", "add", "origin", remote);
gitOk(work, "push", "-q", "origin", "main");
gitOk(work, "remote", "set-head", "origin", "main");
// The guard asks about a push into a folder on this machine, whose receiving hooks would run, so
// origin gets a hosted address once the fixtures' real transfers are done. The guard reads only the
// remote-tracking refs, never the remote itself.
gitOk(work, "remote", "set-url", "origin", "https://example.invalid/remote.git");
gitOk(work, "switch", "-q", "-c", "feat");
const outside = path.join(path.parse(tmp).root, "roborepo-safeguard-entries-nowhere", "x.txt");

// A harness home laid out as an install leaves it: each entry where its harness loads it, and the
// core beside hooks/ unless `core` says otherwise ("missing", or a folder of replacement files).
function installHome(name, core) {
  const home = path.join(tmp, name);
  const place = (file, target) => {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(file, target);
  };
  place(sources.claudePush, path.join(home, ".claude", "hooks", "protected-branch-push.mjs"));
  place(sources.claudeWriteScope, path.join(home, ".claude", "hooks", "provider", "repo-write-scope.mjs"));
  place(sources.codexPush, path.join(home, ".codex", "hooks", "protected-branch-push.mjs"));
  place(sources.codexIdentity, path.join(home, ".codex", "hooks", "codex-shell-identity.mjs"));
  for (const harness of [".claude", ".codex"]) {
    if (core === "missing") continue;
    fs.cpSync(safeguards, path.join(home, harness, "safeguards"), { recursive: true });
    for (const [file, text] of Object.entries(core ?? {})) fs.writeFileSync(path.join(home, harness, "safeguards", file), text);
  }
  return {
    claudePush: path.join(home, ".claude", "hooks", "protected-branch-push.mjs"),
    codexPush: path.join(home, ".codex", "hooks", "protected-branch-push.mjs"),
    claudeWriteScope: path.join(home, ".claude", "hooks", "provider", "repo-write-scope.mjs"),
  };
}

function decide(entry, input, args = []) {
  const result = spawnSync(process.execPath, [entry, ...args], { input: JSON.stringify(input), encoding: "utf8", env });
  assert.equal(result.status, 0, `${entry} exited ${result.status}: ${result.stderr}`);
  if (!result.stdout.trim()) return { decision: "defer", reason: "" };
  const output = JSON.parse(result.stdout).hookSpecificOutput;
  return { decision: output.permissionDecision, reason: output.permissionDecisionReason };
}

const claudePush = { cwd: work, tool_name: "Bash", tool_input: { command: "git push origin feat" } };
const codexPush = { cwd: work, tool_name: "exec_command", tool_input: { cmd: "git push origin feat" } };
const outsideWrite = { cwd: work, tool_name: "Write", tool_input: { file_path: outside } };
const insideWrite = { cwd: work, tool_name: "Write", tool_input: { file_path: path.join(work, "a.txt") } };

try {
  // Installed with its core, each entry decides as from the checkout.
  const intact = installHome("intact");
  assert.equal(decide(intact.claudePush, claudePush).decision, "allow", "an installed Claude entry allows a verified push");
  // Codex rejects a bare PreToolUse allow, so its entry stays silent unless permission-check.mjs asks.
  assert.equal(decide(intact.codexPush, codexPush).decision, "defer", "an installed Codex entry stays silent on a verified push");
  assert.equal(decide(intact.codexPush, codexPush, ["--report-allow"]).decision, "allow", "an installed Codex entry reports a verified push when asked");
  assert.equal(decide(intact.claudeWriteScope, insideWrite).decision, "allow", "an installed write-scope entry allows a write in the checkout");

  // Without the core folder, every request the entry is registered for fails closed.
  const missing = installHome("missing-core", "missing");
  for (const [label, entry, input, expected] of [
    ["Claude push", missing.claudePush, claudePush, "ask"],
    ["Codex push", missing.codexPush, codexPush, "deny"],
    ["Claude write outside the checkout", missing.claudeWriteScope, outsideWrite, "ask"],
    ["Claude write inside the checkout", missing.claudeWriteScope, insideWrite, "ask"],
  ]) {
    const answer = decide(entry, input);
    assert.equal(answer.decision, expected, `${label} without the core folder`);
    assert.match(answer.reason, /safeguards folder .* is missing or cannot load/, `${label}: the reason names the missing folder`);
  }
  // A tool the entry does not judge stays the harness's, core or not.
  assert.equal(decide(missing.claudePush, { cwd: work, tool_name: "Read", tool_input: { file_path: "x" } }).decision, "defer", "a non-shell tool defers without the core");

  // A core that throws fails closed the same way, for a push and for an outside write.
  const throwing = installHome("throwing-core", {
    "push-guard.mjs": "export function decideShellRequest() { throw new Error('broken core') }\nexport function environmentShellsActAsBot() { return false }\n",
    "write-scope.mjs": "export function decideFileRequest() { throw new Error('broken core') }\n",
  });
  for (const [label, entry, input, expected] of [
    ["Claude push", throwing.claudePush, claudePush, "ask"],
    ["Codex push", throwing.codexPush, codexPush, "deny"],
    ["Claude write outside the checkout", throwing.claudeWriteScope, outsideWrite, "ask"],
  ]) {
    const answer = decide(entry, { ...input });
    assert.equal(answer.decision, expected, `${label} with a throwing core`);
    assert.match(answer.reason, /broken core/, `${label}: the reason carries the error`);
  }
  // A throwing core denies every Codex shell call, whatever the core would have said.
  assert.equal(decide(throwing.codexPush, { ...codexPush, tool_input: { cmd: "git push origin main" } }).decision, "deny", "Codex denies any shell call with a throwing core");

  // The core allows a verified push only where the harness routes its shells' git through the
  // backstop; elsewhere the same push asks.
  const { decideShellRequest } = await import(pathToFileURL(path.join(safeguards, "push-guard.mjs")).href);
  const saved = { ...process.env };
  Object.assign(process.env, env);
  try {
    const request = { kind: "shell", command: "git push origin feat", cwd: work, sandboxBypassRequested: false };
    const context = (backstopWired) => ({ gitHooksDir: env.ROBOREPO_GIT_HOOKS_DIR, backstopWired, shellsActAsBot: () => false, harnessHomes: [] });
    assert.equal(decideShellRequest(request, context(true)).decision, "allow", "a wired backstop verifies the push");
    const unwired = decideShellRequest(request, context(false));
    assert.equal(unwired.decision, "ask", "an unwired backstop asks instead of allowing");
    assert.match(unwired.reason, /pre-push check/, "the ask says the backstop is not wired");
    assert.equal(decideShellRequest({ ...request, command: "git push origin main" }, context(false)).decision, "deny", "a protected push is denied either way");
  } finally {
    for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
    Object.assign(process.env, saved);
  }

  console.log("safeguard entries: installed entries decide, fail closed without or with a broken core, and the core needs a wired backstop to allow");
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
