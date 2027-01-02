#!/usr/bin/env node
// The Codex approval hook approves a guarded `roborepo` command's escalation request only in the
// trusted repository the session is in, and stays silent (so Codex asks the user) on any doubt. Runs
// the real hook as a process against throwaway repositories and a throwaway Codex home.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { seedHookSnapshot } from "./lib/hook-snapshot.mjs";
import { CODEX_HOOK_APPROVED_BEHAVIORS } from "../harnesses/codex/hook-approved-commands.mjs";
import { codexTrustsRepository } from "../harnesses/codex/sandbox-advice.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const hook = path.join(repoRoot, "globals/harnesses/codex/hooks/permission-check.mjs");

// The hook carries its own copy of the approved behaviors; it must equal the renderer's.
const hookSource = fs.readFileSync(hook, "utf8");
const hookList = JSON.parse(/const HOOK_APPROVED_BEHAVIORS = (\[[^\]]*\])/.exec(hookSource)[1].replaceAll("'", '"'));
assert.deepEqual(hookList, [...CODEX_HOOK_APPROVED_BEHAVIORS], "the hook and the Codex provider approve the same behaviors");

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "codex-guarded-approval-")));
try {
  const home = path.join(tmp, "home");
  const codexHome = path.join(home, ".codex");
  fs.mkdirSync(codexHome, { recursive: true });
  const stateRoot = seedHookSnapshot(path.join(home, ".roborepo"));
  const gitEnv = { ...process.env, HOME: home, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"]) delete gitEnv[key];
  const git = (cwd, ...args) => {
    const result = spawnSync("git", args, { cwd, encoding: "utf8", env: gitEnv });
    assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
    return result.stdout.trim();
  };
  const repository = (name) => {
    const root = path.join(home, "projects", name);
    fs.mkdirSync(root, { recursive: true });
    git(root, "init", "-q", "-b", "main");
    git(root, "commit", "-q", "--allow-empty", "-m", "init");
    return root;
  };
  const trusted = repository("trusted");
  const untrusted = repository("untrusted");
  const linked = path.join(home, ".worktrees", "trusted", "feat-a");
  git(trusted, "worktree", "add", "-q", "-b", "feat-a", linked);
  const link = path.join(home, "trusted-link");
  fs.symlinkSync(trusted, link);
  const config = (entries) => fs.writeFileSync(path.join(codexHome, "config.toml"), `model = "x"\n${entries.map(([folder, level]) => `\n[projects.${JSON.stringify(folder)}]\ntrust_level = "${level}"\n`).join("")}`);
  config([[trusted, "trusted"], [untrusted, "untrusted"]]);

  const decide = (command, { cwd = trusted, session = cwd, event = "PermissionRequest", workdir, state = stateRoot, env = {} } = {}) => {
    const input = { hook_event_name: event, tool_name: "exec_command", tool_input: { cmd: command, ...(workdir ? { workdir } : {}) }, ...(cwd ? { cwd } : {}) };
    const result = spawnSync(process.execPath, [hook], { cwd: session, input: JSON.stringify(input), encoding: "utf8", env: { ...gitEnv, ROBOREPO_STATE_ROOT: state, CODEX_HOME: codexHome, ...env } });
    assert.equal(result.status, 0, result.stderr);
    const output = result.stdout.trim() ? JSON.parse(result.stdout).hookSpecificOutput : null;
    return output?.decision?.behavior ?? output?.permissionDecision ?? null;
  };
  const approves = (command, options, label) => assert.equal(decide(command, options), "allow", label ?? command);
  const silent = (command, options, label) => assert.equal(decide(command, options), null, label ?? command);

  // ---- approved
  approves("roborepo plans save ~/drafts/plan.md", {}, "a plan save in the trusted primary checkout");
  approves("roborepo delivery worktree feat-b", {}, "a worktree from the primary checkout");
  approves("roborepo delivery fetch origin", { cwd: linked }, "a fetch from a session rooted in a listed linked worktree");
  // The delivery command and every plain form its `next:` line prints.
  for (const command of [
    "roborepo delivery next", "roborepo delivery next --json", "roborepo delivery next --branch feat-b", "roborepo delivery next --resolved",
    "roborepo delivery next --retry-run 8812", "roborepo delivery next --reset-fixes", "roborepo delivery next --base-result linux=fails",
    "roborepo delivery next --remote upstream --timeout 600", "roborepo delivery next --stacked",
  ]) {
    approves(command, {}, `${command}, from the primary checkout`);
    approves(command, { cwd: linked }, `${command}, from a linked worktree`);
  }
  silent("roborepo delivery next --base-result 'CI / linux=fails'", { cwd: linked }, "a check name that needs quoting is left to the user");
  approves("roborepo plans sync-base --continue", { cwd: path.join(linked) }, "plan-lifecycle commands");
  approves("roborepo plans show abc123 --json", { cwd: link, session: link }, "a symlinked repo path resolves to the trusted primary checkout");
  config([[link, "trusted"]]);
  approves("roborepo plans show abc", {}, "a trust entry spelled through a symlink names the real checkout");
  config([[trusted, "trusted"], [untrusted, "untrusted"]]);
  assert.ok(codexTrustsRepository(trusted, codexHome) && !codexTrustsRepository(untrusted, codexHome), "the provider reads trust the way the hook does");

  // ---- refused: the command's words
  silent("roborepo plans save x.md && touch y", {}, "a chained command");
  silent("roborepo plans archive abc --reason \"two words\"", {}, "a quoted argument");
  silent("roborepo plans save $HOME/x.md", {}, "a variable");
  silent("roborepo plans save x.md > out", {}, "a redirection");
  silent("git commit -m x", {}, "raw git");
  assert.notEqual(decide("git push origin feat-a", { cwd: linked }), "allow", "a push the guard cannot verify");
  silent("roborepo update", {}, "update applies new permissions");
  silent("roborepo delivery post-merge --plan abc", {}, "post-merge runs commands a repo lists");
  silent("roborepo plans repair ~/projects", {}, "repair writes every repo below its folder");
  silent("roborepo plans init --worktree-root ~/elsewhere", {}, "a folder flag");
  silent("roborepo plans init --repo-name other", {}, "a repo name, which names a folder too");
  silent("roborepo plans init --repo-name=other", {}, "a repo name given inline");
  silent("roborepo case-study save draft", {}, "a roborepo command outside the approved behaviors");
  silent("roborepo plans save x.md", { event: "PreToolUse" }, "only an escalation request is approved");

  // ---- refused: where it runs
  silent("roborepo plans save x.md", { cwd: untrusted }, "a repo Codex does not trust");
  silent("roborepo plans save x.md", { cwd: untrusted, session: trusted }, "a command aimed at another repo");
  silent("roborepo plans save x.md", { workdir: untrusted }, "a workdir in another repo");
  silent("roborepo plans save x.md", { cwd: null }, "no command folder");
  const pretender = path.join(home, "pretender");
  fs.mkdirSync(pretender);
  fs.writeFileSync(path.join(pretender, ".git"), `gitdir: ${path.join(trusted, ".git", "worktrees", "feat-a")}\n`);
  silent("roborepo plans save x.md", { cwd: pretender }, "a .git file pointing at a repo that does not list the folder");

  // A plans store whose config names a folder only the repo chose.
  const stored = repository("stored");
  const store = path.join(home, ".worktrees", "stored", "repo_plans");
  git(stored, "worktree", "add", "-q", "-b", "repo-plans", store);
  config([[trusted, "trusted"], [stored, "trusted"]]);
  const plansConfig = (worktreeRoot) => {
    fs.mkdirSync(path.join(store, "plans"), { recursive: true });
    fs.writeFileSync(path.join(store, "plans", "plans-config.json"), JSON.stringify({ schemaVersion: 1, worktreeRoot, worktreeRepoName: "stored", namespaces: {} }));
  };
  plansConfig(path.join(tmp, "elsewhere"));
  silent("roborepo delivery worktree feat-c", { cwd: stored }, "a worktree folder named only by the plans config");
  plansConfig("~/.worktrees");
  approves("roborepo delivery worktree feat-c", { cwd: stored }, "a plans config folder inside ~/.worktrees");
  // A symlink inside ~/.worktrees that leads out of it does not make a missing folder below it approved.
  fs.mkdirSync(path.join(tmp, "outside-target"), { recursive: true });
  fs.symlinkSync(path.join(tmp, "outside-target"), path.join(home, ".worktrees", "link-out"));
  plansConfig("~/.worktrees/link-out/new");
  silent("roborepo delivery worktree feat-c", { cwd: stored }, "a folder reached through a symlink out of ~/.worktrees");
  plansConfig("~/.worktrees");
  silent("roborepo plans save x.md", { cwd: store }, "a session rooted in the plans store worktree");

  // ---- refused: the user's own settings and a missing snapshot module
  const withOverrides = (overrides) => {
    const state = seedHookSnapshot(path.join(home, `state-${Math.random().toString(36).slice(2)}`));
    fs.writeFileSync(path.join(state, "command-overrides.json"), JSON.stringify(overrides));
    return state;
  };
  silent("roborepo plans save x.md", { state: withOverrides({ behaviors: { "plan-store-commands": "ask" }, commands: {} }) }, "a personal ask on the behavior");
  silent("roborepo plans save x.md", { state: withOverrides({ behaviors: {}, commands: { "roborepo plans save": { tokens: ["roborepo", "plans", "save"], bucket: "ask" } } }) }, "a personal ask command rule");
  assert.equal(decide("roborepo plans save x.md", { state: withOverrides({ behaviors: {}, commands: { "roborepo plans": { tokens: ["roborepo", "plans"], bucket: "deny" } } }) }), "deny", "a personal deny command rule denies");
  const noModule = seedHookSnapshot(path.join(home, "state-no-module"));
  fs.rmSync(path.join(noModule, "hook-snapshot", "modules", "repositories", "command-approval.mjs"));
  silent("roborepo plans save x.md", { state: noModule }, "a snapshot without the approval module");
  fs.rmSync(path.join(codexHome, "config.toml"));
  silent("roborepo plans save x.md", {}, "no Codex config to read trust from");

  console.log("codex-guarded-approval-check: ok");
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
