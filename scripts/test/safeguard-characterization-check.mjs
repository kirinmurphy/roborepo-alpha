#!/usr/bin/env node
// Pins the decisions RoboRepo's safeguard hooks give Claude and Codex for a fixed set of inputs, run
// through each harness's real hook entry with the input on stdin, as the harness runs it.
//
// The expected decisions live in fixtures/safeguard-characterization.json. They were recorded from
// the hooks as they were before the push guard and write-scope check moved into one harness-neutral
// core, so a later change to the core or to an entry that alters any of them fails here. Run with
// `--record` to rewrite the fixture from the current hooks, only when a decision is meant to change.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { seedHookSnapshot } from "./lib/hook-snapshot.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const fixtureFile = path.join(repoRoot, "scripts/test/fixtures/safeguard-characterization.json");
const record = process.argv.includes("--record");

const entries = {
  claudePush: path.join(repoRoot, "globals/system/hooks/claude/protected-branch-push.mjs"),
  codexPush: path.join(repoRoot, "globals/harnesses/codex/hooks/protected-branch-push.mjs"),
  claudeWriteScope: path.join(repoRoot, "globals/harnesses/claude/hooks/repo-write-scope.mjs"),
};
const gitHooks = path.join(repoRoot, "globals/system/git-hooks");

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-safeguard-characterization-")));
const home = path.join(tmp, "home");
fs.mkdirSync(home);
const baseEnv = {
  PATH: process.env.PATH,
  HOME: home,
  TMPDIR: process.env.TMPDIR ?? os.tmpdir(),
  GIT_CONFIG_GLOBAL: path.join(tmp, "gitconfig"),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com",
};
fs.writeFileSync(baseEnv.GIT_CONFIG_GLOBAL, "");

function gitOk(cwd, ...args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: baseEnv });
  assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
}

// Fixtures: a remote whose default branch is trunk; a primary checkout on a feature branch; a
// primary checkout on main; a linked worktree of the feature checkout; a loose scratch folder.
const remote = path.join(tmp, "remote.git");
const work = path.join(tmp, "work");
const onMain = path.join(tmp, "on-main");
const linked = path.join(tmp, "linked");
const scratch = path.join(tmp, "scratch");
const outside = path.join(tmp, "outside");
fs.mkdirSync(scratch);
fs.mkdirSync(outside);
gitOk(tmp, "init", "-q", "--bare", "-b", "trunk", remote);
gitOk(tmp, "init", "-q", "-b", "main", work);
fs.writeFileSync(path.join(work, "a.txt"), "a\n");
gitOk(work, "add", "a.txt");
gitOk(work, "commit", "-q", "-m", "init");
gitOk(work, "remote", "add", "origin", remote);
gitOk(work, "push", "-q", "origin", "main", "main:trunk");
gitOk(work, "remote", "set-head", "origin", "trunk");
gitOk(work, "switch", "-q", "-c", "feat");
gitOk(tmp, "clone", "-q", "-b", "main", remote, onMain);
gitOk(onMain, "remote", "set-head", "origin", "trunk");
gitOk(work, "worktree", "add", "-q", "-b", "linked-feat", linked);
// The guard refuses a push into a folder on this machine, whose receiving hooks would run, so
// origin gets a hosted address once the fixtures' real transfers are done. The guard reads only the
// remote-tracking refs, never the remote itself.
gitOk(work, "remote", "set-url", "origin", "https://example.invalid/remote.git");
gitOk(onMain, "remote", "set-url", "origin", "https://example.invalid/remote.git");

// The GitHub agent identity, installed: the package's Git config file, the bot's gh folder, and a
// Codex config that gives every shell the bot.
const identityState = path.join(tmp, "identity-state");
const botGh = path.join(identityState, "github-agent", "gh");
fs.mkdirSync(path.join(identityState, "package-runtime", "github-agent-identity"), { recursive: true });
fs.writeFileSync(path.join(identityState, "package-runtime", "github-agent-identity", "gitconfig"), "");
const codexHome = path.join(tmp, "codex-home");
fs.mkdirSync(codexHome);
fs.writeFileSync(path.join(codexHome, "config.toml"),
  `[shell_environment_policy.set]\nGH_CONFIG_DIR = "${botGh}"\nGH_TOKEN = ""\nGITHUB_TOKEN = ""\n`);

const plainState = path.join(tmp, "plain-state");
// The write-scope check reads the permission manifest only from the hook snapshot.
seedHookSnapshot(plainState);
const shellEnv = {
  ...baseEnv,
  ROBOREPO_GIT_HOOKS_DIR: gitHooks,
  ROBOREPO_TEMP_ROOTS: scratch,
  ROBOREPO_STATE_ROOT: plainState,
  CODEX_HOME: codexHome,
};
const identityEnv = { ...shellEnv, ROBOREPO_STATE_ROOT: identityState, GH_CONFIG_DIR: botGh };
// File cases judge paths without touching them, so "outside" and the harness home are paths that do
// not exist, away from every temp folder that holds the fixtures.
const nowhere = path.join(path.parse(tmp).root, "roborepo-characterization-nowhere");
const fileHome = path.join(nowhere, "home");
const fileEnv = { ...baseEnv, HOME: fileHome, ROBOREPO_STATE_ROOT: plainState };

const places = { work, onMain, linked, scratch, outside, home, nowhere, fileHome };
const fill = (text) => text.replace(/\{(\w+)\}/g, (_, name) => places[name]);
// Shell commands get each path single-quoted, so a temp folder with a space stays one operand.
const shellQuote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
const fillShell = (text) => text.replace(/\{(\w+)\}/g, (_, name) => shellQuote(places[name]));

// Shell cases run through both push-guard entries. `cwd` names a fixture folder; `env` picks the
// identity environment; `claudeOnly` marks input only Claude sends.
const shellCases = [
  { id: "unprotected-push", command: "git push -u origin feat" },
  { id: "unprotected-push-head", command: "git push origin HEAD" },
  { id: "protected-push-main", command: "git push origin main" },
  { id: "protected-push-default", command: "git push origin HEAD:trunk" },
  { id: "protected-push-plans-store", command: "git push origin HEAD:repo-plans" },
  { id: "force-push-flag", command: "git push --force origin feat" },
  { id: "force-push-refspec", command: "git push origin +feat" },
  { id: "push-all", command: "git push --all origin" },
  { id: "push-no-verify", command: "git push origin feat --no-verify" },
  { id: "push-chained", command: "git push origin feat && touch chained.txt" },
  { id: "push-through-shell", command: "echo git push origin main | sh" },
  { id: "push-env-prefix", command: "GIT_DIR=x git push origin feat" },
  { id: "push-mentioned", command: "git log --grep push" },
  { id: "branch-create-primary", command: "git switch -c other" },
  { id: "branch-move-off-main", cwd: "onMain", command: "git switch feat" },
  { id: "branch-create-linked", cwd: "linked", command: "git switch -c other" },
  { id: "merge-into-main", cwd: "onMain", command: "git merge feat" },
  { id: "pull-ff-main", cwd: "onMain", command: "git pull --ff-only" },
  { id: "merge-into-feature", command: "git merge main" },
  { id: "delete-on-main", cwd: "onMain", command: "rm a.txt" },
  { id: "reset-hard-on-main", cwd: "onMain", command: "git reset --hard" },
  { id: "clean-on-main", cwd: "onMain", command: "git clean -fd" },
  { id: "delete-on-feature", command: "rm a.txt" },
  { id: "delete-in-temp", cwd: "onMain", command: "rm -rf {scratch}/x" },
  { id: "gh-api-write", command: "gh api repos/o/r -X POST -f a=b" },
  { id: "gh-api-read", command: "gh api repos/o/r" },
  { id: "gh-pr-merge", command: "gh pr merge 12" },
  { id: "gh-global-flag-merge", command: "gh -R o/r pr merge 12" },
  { id: "gh-pr-view", command: "gh pr view 12" },
  { id: "gh-auth-token", command: "gh auth token" },
  { id: "gh-api-as-bot", command: "gh api repos/o/r", env: "identity" },
  { id: "gh-api-merge-as-bot", command: "gh api -X PUT repos/o/r/pulls/1/merge", env: "identity" },
  { id: "gh-api-bot-token-override", command: "GH_TOKEN=x gh api repos/o/r", env: "identity" },
  { id: "nested-codex-override", command: "codex exec -c 'shell_environment_policy.inherit=all' 'open a pr'", env: "identity" },
  { id: "nested-codex-plain", command: "codex exec -c 'model=\"o3\"' 'list files'", env: "identity" },
  { id: "nested-codex-no-identity", command: "codex exec -c 'shell_environment_policy.inherit=all' 'open a pr'" },
  { id: "plain-command", command: "git status" },
  { id: "unsandboxed-delete", command: "rm {work}/a.txt", sandboxBypass: true, claudeOnly: true },
  { id: "unsandboxed-delete-elsewhere", command: "rm {onMain}/../elsewhere/a.txt", sandboxBypass: true, claudeOnly: true },
  { id: "unsandboxed-temp-delete", command: "rm {scratch}/x", sandboxBypass: true, claudeOnly: true },
  { id: "unsandboxed-push", command: "git push origin feat", sandboxBypass: true, claudeOnly: true },
];

// Malformed or out-of-scope input, as raw stdin text.
const rawShellCases = [
  { id: "not-json", stdin: "not json" },
  { id: "empty-object", stdin: "{}" },
  { id: "non-shell-tool", stdin: JSON.stringify({ cwd: "{work}", tool_name: "Read", tool_input: { file_path: "{work}/a.txt" } }) },
  { id: "command-not-string", stdin: JSON.stringify({ cwd: "{work}", tool_name: "Bash", tool_input: { command: 42 } }) },
];

// File cases run through Claude's write-scope entry.
const fileCases = [
  { id: "read-inside", tool: "Read", cwd: "work", file: "{work}/a.txt" },
  { id: "write-inside", tool: "Write", cwd: "work", file: "{work}/new.txt" },
  { id: "edit-inside-new-folder", tool: "Edit", cwd: "work", file: "{work}/deep/new/file.txt" },
  { id: "read-sibling-worktree", tool: "Read", cwd: "linked", file: "{work}/a.txt" },
  { id: "write-sibling-worktree", tool: "Write", cwd: "linked", file: "{work}/a.txt" },
  { id: "write-other-repo", tool: "Write", cwd: "work", file: "{onMain}/a.txt" },
  { id: "read-outside", tool: "Read", cwd: "work", file: "{nowhere}/x.txt" },
  { id: "write-outside", tool: "Write", cwd: "work", file: "{nowhere}/x.txt" },
  { id: "write-temp", tool: "Write", cwd: "work", file: "{tmpdir}/roborepo-characterization-loose.txt" },
  { id: "write-harness-home", tool: "Write", cwd: "work", file: "{fileHome}/.claude/x.json" },
  { id: "write-outside-no-repo", tool: "Write", cwd: "outside", file: "{nowhere}/x.txt" },
];
const rawFileCases = [
  { id: "file-not-json", stdin: "not json" },
  { id: "file-no-path", stdin: JSON.stringify({ cwd: "{work}", tool_name: "Write", tool_input: {} }) },
];
// A folder listed as temporary for Claude on every platform. os.tmpdir() is not: on macOS it is the
// per-user folder, which is listed for Codex only.
places.tmpdir = fs.realpathSync("/tmp");

// --report-allow: Codex's entry prints nothing for a verified push (Codex rejects a bare PreToolUse
// allow) unless asked, as permission-check.mjs asks. The set records the guard's decision, so it asks
// too; Claude's entries ignore the flag. protected-branch-push-check covers the silent form.
function run(entry, stdin, env) {
  const result = spawnSync(process.execPath, [entry, "--report-allow"], { input: stdin, encoding: "utf8", env, timeout: 20000 });
  assert.equal(result.status, 0, `${path.basename(entry)} exited ${result.status}: ${result.stderr}`);
  if (!result.stdout.trim()) return "defer";
  return JSON.parse(result.stdout).hookSpecificOutput.permissionDecision;
}

function claudeShellInput(c) {
  const toolInput = { command: fillShell(c.command) };
  if (c.sandboxBypass) toolInput.dangerouslyDisableSandbox = true;
  return JSON.stringify({ cwd: places[c.cwd ?? "work"], hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: toolInput });
}
function codexShellInput(c) {
  return JSON.stringify({ cwd: places[c.cwd ?? "work"], hook_event_name: "PreToolUse", tool_name: "exec_command", tool_input: { cmd: fillShell(c.command) } });
}

const observed = {};
for (const c of shellCases) {
  const env = c.env === "identity" ? identityEnv : shellEnv;
  observed[c.id] = { claude: run(entries.claudePush, claudeShellInput(c), env) };
  if (!c.claudeOnly) observed[c.id].codex = run(entries.codexPush, codexShellInput(c), env);
}
// Codex also names its shell tool Bash in some payloads; one case pins that spelling.
observed["codex-bash-tool-name"] = {
  codex: run(entries.codexPush, JSON.stringify({ cwd: work, tool_name: "Bash", tool_input: { command: "git push origin main" } }), shellEnv),
};
for (const c of rawShellCases) {
  observed[c.id] = {
    claude: run(entries.claudePush, fill(c.stdin), shellEnv),
    codex: run(entries.codexPush, fill(c.stdin), shellEnv),
  };
}
for (const c of fileCases) {
  const stdin = JSON.stringify({ cwd: places[c.cwd], hook_event_name: "PreToolUse", tool_name: c.tool, tool_input: { file_path: fill(c.file) } });
  observed[c.id] = { claude: run(entries.claudeWriteScope, stdin, fileEnv) };
}
for (const c of rawFileCases) observed[c.id] = { claude: run(entries.claudeWriteScope, fill(c.stdin), fileEnv) };

fs.rmSync(tmp, { recursive: true, force: true });

if (record) {
  fs.mkdirSync(path.dirname(fixtureFile), { recursive: true });
  fs.writeFileSync(fixtureFile, `${JSON.stringify(observed, null, 2)}\n`);
  console.log(`recorded ${Object.keys(observed).length} safeguard cases to ${path.relative(repoRoot, fixtureFile)}`);
} else {
  const expected = JSON.parse(fs.readFileSync(fixtureFile, "utf8"));
  assert.deepEqual(Object.keys(observed).sort(), Object.keys(expected).sort(), "the characterization cases match the recorded set");
  for (const [id, decisions] of Object.entries(expected)) {
    for (const [harness, decision] of Object.entries(decisions)) {
      assert.equal(observed[id][harness], decision, `${harness}: ${id}`);
    }
  }
  console.log(`safeguard characterization: ${Object.keys(expected).length} cases match on every recorded harness`);
}
