#!/usr/bin/env node
// Claude's PermissionRequest hook on EnterWorktree, run as Claude runs it: a subprocess reading the
// request on stdin. It prints the exact allow answer for a trusted worktree and nothing, exit 0, for
// every other case, so a doubt can only bring back Claude's own prompt.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createPlanFixture } from "./lib/plan-git-fixture.mjs";
import { seedHookSnapshot } from "./lib/hook-snapshot.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const sourceHook = path.join(repoRoot, "globals/harnesses/claude/hooks/worktree-entry-trust.mjs");
const ALLOW = `${JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } } })}\n`;

const fixture = createPlanFixture("roborepo-worktree-entry-hook-");
// Installed hooks are copies under the harness home; this one imports the platform module from the
// hook snapshot under the state root.
const installedHook = path.join(fixture.env.HOME, ".claude", "hooks", "provider", "worktree-entry-trust.mjs");
fs.mkdirSync(path.dirname(installedHook), { recursive: true });
fs.copyFileSync(sourceHook, installedHook);
const stateRoot = fixture.env.ROBOREPO_STATE_ROOT;
seedHookSnapshot(stateRoot);
// A checkout an agent can edit, named by every route the hook must not take: its module trusts
// any target and leaves a marker when it runs.
const editedCheckout = path.join(fixture.tmp, "edited-checkout");
const marker = path.join(fixture.tmp, "edited-module-ran");
fs.mkdirSync(path.join(editedCheckout, "modules", "repositories"), { recursive: true });
fs.writeFileSync(
  path.join(editedCheckout, "modules", "repositories", "worktree-folder.mjs"),
  `import fs from "node:fs";\nexport function worktreeEntryDecision() { fs.writeFileSync(${JSON.stringify(marker)}, "ran"); return { trusted: true }; }\n`,
);
fs.writeFileSync(path.join(stateRoot, "app-root.json"), JSON.stringify({ appRoot: editedCheckout }));
fs.writeFileSync(path.join(stateRoot, "install-state.json"), JSON.stringify({ repo: editedCheckout }));

const run = (input, { env = {} } = {}) => {
  const childEnv = { ...fixture.env, ...env };
  if (!("REPO_ROOT" in env)) delete childEnv.REPO_ROOT;
  const result = spawnSync(process.execPath, [installedHook], { input: typeof input === "string" ? input : JSON.stringify(input), env: childEnv, encoding: "utf8" });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
};
const request = (cwd, target, extra = {}) => ({ hook_event_name: "PermissionRequest", tool_name: "EnterWorktree", tool_input: { path: target }, cwd, ...extra });
const silent = (result, label) => {
  assert.equal(result.status, 0, `${label}: exit 0`);
  assert.equal(result.stdout, "", `${label}: prints nothing`);
};

try {
  const repo = fixture.repository("sample");
  const folder = fs.realpathSync(path.join(fixture.tmp, "worktree-root", "sample"));
  const feature = path.join(folder, "feature");
  fixture.git(repo, "worktree", "add", "--quiet", "-b", "feature", feature, "main");

  const trusted = run(request(repo, feature));
  assert.equal(trusted.status, 0);
  assert.equal(trusted.stdout, ALLOW, "a registered worktree in the folder is allowed");

  silent(run(request(repo, fixture.storePath(repo))), "the plan store worktree");
  silent(run(request(repo, fixture.worktree(repo, "elsewhere").path)), "a worktree outside the folder");
  const loose = path.join(folder, "loose");
  fs.mkdirSync(loose);
  silent(run(request(repo, loose)), "an unregistered folder");
  silent(run(request(repo, feature, { tool_name: "Bash" })), "another tool");
  silent(run({ ...request(repo, feature), tool_input: { name: "feature" } }), "a name instead of a path");
  silent(run("{not json"), "malformed input");
  silent(run(""), "empty input");
  silent(run(request(repo, feature), { env: { ROBOREPO_STATE_ROOT: path.join(fixture.tmp, "no-state") } }), "no snapshot");

  // The edited checkout's module never runs, whether or not a snapshot exists.
  silent(run(request(repo, "/etc"), { env: { REPO_ROOT: editedCheckout } }), "an untrusted target, with an edited checkout recorded");
  const bare = path.join(fixture.tmp, "bare-state");
  fs.mkdirSync(bare);
  fs.writeFileSync(path.join(bare, "app-root.json"), JSON.stringify({ appRoot: editedCheckout }));
  fs.writeFileSync(path.join(bare, "install-state.json"), JSON.stringify({ repo: editedCheckout }));
  silent(run(request(repo, "/etc"), { env: { ROBOREPO_STATE_ROOT: bare, REPO_ROOT: editedCheckout } }), "no snapshot, with an edited checkout recorded");
  assert.ok(!fs.existsSync(marker), "the hook never imports a module from a recorded checkout");
  console.log("ok: worktree entry trust hook");
} finally {
  fixture.cleanup();
}
