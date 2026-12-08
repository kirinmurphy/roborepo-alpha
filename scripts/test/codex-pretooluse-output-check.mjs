#!/usr/bin/env node
// Proves every Codex PreToolUse hook answers only in a form Codex accepts. Codex 0.174.0 reports any
// other answer as "Hook failed" and ignores it; the rejected forms below are the messages its binary
// prints for them. Allowed, denied, rewritten, and verified-push commands are each run through every
// PreToolUse hook that hooks-codex.json registers, the way Codex desktop sends a shell call.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { seedHookSnapshot } from "./lib/hook-snapshot.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const codexHooks = path.join(repoRoot, "globals/harnesses/codex/hooks");
const registry = JSON.parse(fs.readFileSync(path.join(repoRoot, "globals/harnesses/codex/hooks-codex.json"), "utf8"));

// The registered commands name the installed copy; run the source copy beside hooks-codex.json.
const hookFiles = registry.hooks.PreToolUse
  .flatMap((group) => group.hooks)
  .map((entry) => entry.command.match(/\.codex\/hooks\/([\w.-]+\.mjs)/)?.[1])
  .filter(Boolean)
  .map((name) => path.join(codexHooks, name));
assert.ok(hookFiles.length >= 3, `expected the Codex PreToolUse hooks, found: ${hookFiles.join(", ")}`);

// Returns why Codex would reject this stdout, or null when it accepts it.
function codexRejects(stdout) {
  if (!stdout.trim()) return null;
  let output;
  try {
    output = JSON.parse(stdout);
  } catch {
    return "hook returned invalid pre-tool-use JSON output";
  }
  if (output.continue === false) return "unsupported continue:false";
  if (output.suppressOutput) return "unsupported suppressOutput";
  if (output.stopReason) return "unsupported stopReason";
  if (output.decision === "approve") return "unsupported decision:approve";
  if (output.reason && !output.decision) return "reason without decision";
  const specific = output.hookSpecificOutput;
  if (!specific) return null;
  if (specific.hookEventName !== "PreToolUse") return `hookEventName ${specific.hookEventName}`;
  const { permissionDecision: decision, permissionDecisionReason: reason, updatedInput } = specific;
  if (reason !== undefined && decision === undefined) return "permissionDecisionReason without permissionDecision";
  if (updatedInput !== undefined && decision !== "allow") return "updatedInput without permissionDecision:allow";
  if (decision === "ask") return "unsupported permissionDecision:ask";
  if (decision === "allow" && updatedInput === undefined) return "unsupported permissionDecision:allow";
  if (decision === "allow" && typeof updatedInput.command !== "string") return "updatedInput without string field `command`";
  if (decision === "deny" && !(typeof reason === "string" && reason.trim())) {
    return "permissionDecision:deny without a non-empty permissionDecisionReason";
  }
  if (decision !== undefined && !["allow", "deny"].includes(decision)) return `unknown permissionDecision:${decision}`;
  return null;
}

// The checker itself must catch the answers Codex rejected in practice.
for (const [stdout, expected] of [
  ['{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow","permissionDecisionReason":"ok"}}', "unsupported permissionDecision:allow"],
  ['{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"ask","permissionDecisionReason":"ok"}}', "unsupported permissionDecision:ask"],
  ['{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny"}}', "permissionDecision:deny without a non-empty permissionDecisionReason"],
]) assert.equal(codexRejects(stdout), expected, stdout);
assert.equal(codexRejects('{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow","updatedInput":{"command":"x"}}}'), null);

const home = path.join(os.tmpdir(), `roborepo-codex-pretooluse-${randomUUID()}`);
const gitEnv = {
  ...process.env, HOME: home, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com",
};
const git = (cwd, ...args) => {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", env: gitEnv });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
};
try {
  // A work tree on a feature branch with a recorded remote default, so a feature push is verified.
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
  const env = {
    ...gitEnv,
    ROBOREPO_STATE_ROOT: seedHookSnapshot(path.join(home, ".roborepo")),
    ROBOREPO_GIT_HOOKS_DIR: path.join(repoRoot, "globals/system/git-hooks"),
  };

  let answered = 0;
  for (const command of [
    "git status", // allow bucket
    "roborepo delivery worktree demo", // allow bucket
    "git push origin feature", // verified push
    "git push origin main", // deny
    "git push --force origin feature", // deny bucket
    "git pull origin main", // ask bucket, left to Codex
    "pnpm lint", // output rewrite
    "npx tsc --noEmit", // allow bucket plus rewrite
    "vitest --watch", // denied flag
    "printf 'ok' > codex-probe.txt",
  ]) {
    for (const hook of hookFiles) {
      const result = spawnSync(process.execPath, [hook], {
        cwd: work, env, encoding: "utf8",
        input: JSON.stringify({ cwd: work, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } }),
      });
      assert.equal(result.status, 0, `${path.basename(hook)} exited ${result.status} on ${command}: ${result.stderr}`);
      const rejected = codexRejects(result.stdout);
      assert.equal(rejected, null, `${path.basename(hook)} on \`${command}\`: Codex rejects ${rejected}: ${result.stdout}`);
      if (result.stdout.trim()) answered += 1;
    }
  }
  // Guards against a vacuous pass: denials and rewrites still answer.
  assert.ok(answered >= 4, `expected the hooks to answer some commands, answered ${answered}`);
} finally {
  fs.rmSync(home, { recursive: true, force: true });
}
console.log("codex-pretooluse-output-check passed");
