#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import { renderCodexRules, renderCodexConfig } from "../harnesses/permissions-render.mjs";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { seedHookSnapshot } from "./lib/hook-snapshot.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const hook = path.join(repoRoot, "globals/harnesses/codex/hooks/permission-check.mjs");
const home = path.join(os.tmpdir(), `roborepo-command-permission-${randomUUID()}`);
// The hook reads its manifest from the snapshot under the state root, so each state root here holds one.
const env = { ...process.env, HOME: home, ROBOREPO_STATE_ROOT: seedHookSnapshot(path.join(home, ".roborepo")) };

for (const [toolName, key] of [["Bash", "command"], ["exec_command", "cmd"]]) {
  for (const [command, expected] of [
    // Codex rejects a PreToolUse allow without a rewrite, so an allowed command gets no answer.
    ["git status", undefined],
    ["git push --force origin feature/demo", "deny"],
    // An ask-bucket command (pull-code) defers to Codex's native approval, alone or chained.
    ["git pull origin main", undefined],
    ["git pull origin main && git status", undefined],
    ["git push origin feature/demo && touch chained.txt", "deny"],
    ["git status && touch chained.txt", undefined],
    ["git status; touch chained.txt", undefined],
    ["git status | sh", undefined],
    ["git status > status.txt", undefined],
    ["git status $(touch chained.txt)", undefined],
  ]) {
    const result = spawnSync(process.execPath, [hook], {
      input: JSON.stringify({ tool_name: toolName, tool_input: { [key]: command } }),
      encoding: "utf8", env,
    });
    assert.equal(result.status, 0, result.stderr);
    const output = result.stdout.trim() ? JSON.parse(result.stdout).hookSpecificOutput : undefined;
    assert.equal(output?.permissionDecision, expected, `${toolName}/${key}: ${command}`);
    // A delegated push denial can carry the branch guard’s reason.
    if (expected) assert.match(output.permissionDecisionReason, /^roborepo(?: permissions)?:/);
  }
}
for (const command of ["rm scratch.txt", "git status", "git pull", "git switch feature/demo"]) {
  const result = spawnSync(process.execPath, [hook], {
    input: JSON.stringify({ hook_event_name: "PermissionRequest", tool_name: "Bash", tool_input: { command } }),
    encoding: "utf8", env,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "", `${command}: leave native approval to the configured reviewer`);
}
const hooks = JSON.parse(fs.readFileSync(path.join(repoRoot, "globals/harnesses/codex/hooks-codex.json"), "utf8"));
assert.ok(hooks.hooks.PermissionRequest.some((group) =>
  new RegExp(group.matcher).test("Bash") && group.hooks.some((entry) => entry.command.includes("permission-check.mjs"))));
const manifest = { behaviors: [
  { id: "delete", kind: "commands", commands: [["rm"]], bucket: "ask" },
  { id: "force", kind: "commands", commands: [["git", "push", "--force"]], bucket: "deny" },
], commands: { allow: [["git", "status"]] } };
const rules = renderCodexRules(manifest, { commands: {
  "custom action": { tokens: ["custom", "action"], bucket: "ask" },
} });
assert.match(rules, /pattern=\["rm"\], decision="prompt"/);
assert.match(rules, /pattern=\["custom", "action"\], decision="prompt"/);
assert.match(rules, /pattern=\["git", "push", "--force"\], decision="forbidden"/);
assert.match(rules, /pattern=\["git", "status"\], decision="allow"/);
for (const reviewer of ["user", "auto_review"]) {
  const config = renderCodexConfig(`approvals_reviewer = "${reviewer}"\nmodel_reasoning_effort = "high"\n`, manifest.behaviors, [], "fixture");
  assert.deepEqual(config.match(/^approvals_reviewer.*$/gm), [`approvals_reviewer = "${reviewer}"`], "the user's reviewer is kept, once");
  assert.ok(config.split(/^\[/m)[0].includes("approvals_reviewer"), "it stays above the first table, where Codex reads it");
}
assert.deepEqual(renderCodexConfig('model = "x"\n', manifest.behaviors, [], "fixture").match(/^approvals_reviewer.*$/gm), ['approvals_reviewer = "user"'], "with none set, the person approves");
// The hook applies agentIdentityBucket when the GitHub agent identity package's Git config file is
// installed under the state root, and the default buckets without it.
{
  const identityState = seedHookSnapshot(path.join(home, "identity-state"));
  const identityEnv = { ...env, ROBOREPO_STATE_ROOT: identityState };
  const decide = (command, hookEnv) => {
    const result = spawnSync(process.execPath, [hook], {
      input: JSON.stringify({ tool_name: "Bash", tool_input: { command } }), encoding: "utf8", env: hookEnv,
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim() ? JSON.parse(result.stdout).hookSpecificOutput.permissionDecision : undefined;
  };
  assert.equal(decide("gh api repos/o/r", identityEnv), "deny", "without the identity, gh api is denied");
  assert.equal(decide("gh pr comment 1 --body hi", identityEnv), undefined, "without the identity, posting defers to the prompt");
  const asset = path.join(identityState, "package-runtime", "github-agent-identity", "gitconfig");
  fs.mkdirSync(path.dirname(asset), { recursive: true });
  fs.writeFileSync(asset, "");
  assert.notEqual(decide("gh api repos/o/r", identityEnv), "deny", "with the identity, gh api is not denied");
  // Allowed, which on PreToolUse means no answer: Codex rejects an allow without a rewrite.
  assert.equal(decide("gh pr comment 1 --body hi", identityEnv), undefined, "with the identity, posting is not denied");
  assert.equal(decide("gh pr merge 1", identityEnv), "deny", "merging stays denied");
  // A personal override still wins over the identity bucket.
  fs.writeFileSync(path.join(identityState, "command-overrides.json"), JSON.stringify({ behaviors: { "read-and-reply-on-github": "deny" }, commands: {} }));
  assert.equal(decide("gh api repos/o/r", identityEnv), "deny", "a personal deny beats the identity bucket");
  fs.rmSync(identityState, { recursive: true, force: true });
}
// The push guard decides every generic push, with push-code in ask (no identity) and in allow (the
// agent identity installed). Codex PreToolUse cannot ask, so a push the guard does not verify is
// denied: here, one that names the program carrying it.
{
  const gitEnv = { ...env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
  const git = (cwd, ...args) => {
    const result = spawnSync("git", args, { cwd, encoding: "utf8", env: gitEnv });
    assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  };
  const remote = path.join(home, "remote.git");
  const work = path.join(home, "work");
  fs.mkdirSync(home, { recursive: true });
  git(home, "init", "-q", "--bare", "-b", "main", remote);
  git(home, "init", "-q", "-b", "main", work);
  git(work, "commit", "-q", "--allow-empty", "-m", "init");
  git(work, "remote", "add", "origin", remote);
  git(work, "push", "-q", "origin", "main");
  git(work, "remote", "set-head", "origin", "main");
  git(work, "switch", "-q", "-c", "feature");
  // From here the guard sees origin as hosted. `mirror` is the bare repository in a folder, whose
  // receiving hooks a push would run outside the sandbox.
  git(work, "remote", "set-url", "origin", "https://example.invalid/remote.git");
  git(work, "remote", "add", "mirror", remote);
  git(work, "update-ref", "refs/remotes/mirror/main", "HEAD");
  git(work, "symbolic-ref", "refs/remotes/mirror/HEAD", "refs/remotes/mirror/main");
  // A repository with no receiving hook runs nothing of its own, so give it one.
  fs.writeFileSync(path.join(remote, "hooks", "pre-receive"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const gitHooks = path.join(repoRoot, "globals/system/git-hooks");
  for (const identity of [false, true]) {
    const state = seedHookSnapshot(path.join(home, identity ? "push-identity-state" : "push-state"));
    if (identity) {
      const asset = path.join(state, "package-runtime", "github-agent-identity", "gitconfig");
      fs.mkdirSync(path.dirname(asset), { recursive: true });
      fs.writeFileSync(asset, "");
    }
    const decide = (command) => {
      const result = spawnSync(process.execPath, [hook], {
        input: JSON.stringify({ cwd: work, tool_name: "Bash", tool_input: { command } }),
        encoding: "utf8", env: { ...gitEnv, ROBOREPO_STATE_ROOT: state, ROBOREPO_GIT_HOOKS_DIR: gitHooks },
      });
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim() ? JSON.parse(result.stdout).hookSpecificOutput.permissionDecision : undefined;
    };
    const label = identity ? "with the agent identity" : "without the agent identity";
    for (const command of [
      "git push --receive-pack=./probe.sh origin feature",
      "git push --receive-pack ./probe.sh origin feature",
      "git push --exec=./probe.sh origin feature",
      "git push origin main",
      "git push mirror feature",
    ]) assert.equal(decide(command), "deny", `${label}: ${command}`);
    assert.equal(decide("git push origin feature"), undefined, `${label}: a plain feature push gets no PreToolUse answer`);
  }
}
fs.rmSync(home, { recursive: true, force: true });
console.log("codex-command-permission-check passed");
