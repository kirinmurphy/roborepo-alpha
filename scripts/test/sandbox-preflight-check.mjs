#!/usr/bin/env node
// A guarded command that a sandbox would block stops before it changes anything, with one message:
// the repo, what was blocked, and the smallest next step. Covers the write check, the Codex remote
// checks, each branch of the Codex advice in order, generic advice outside a known harness, and the
// JSON form. Unwritable folders are made with chmod, so the check skips them when run as root.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { SANDBOX_BLOCKED, formatSandboxBlock, sandboxBlockJson, sandboxHarnessRunning, sandboxPreflight } from "../cli/sandbox-preflight.mjs";
import { codexBlockedAdvice, codexRemoteBlock } from "../harnesses/codex/sandbox-advice.mjs";
import { unwritablePaths } from "../../modules/repositories/sandbox-access.mjs";

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sandbox-preflight-")));
const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: "1" };
const git = (cwd, ...args) => {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", env: gitEnv });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
};
try {
  const codexHome = path.join(tmp, "codex-home");
  fs.mkdirSync(path.join(codexHome, "rules"), { recursive: true });
  const repo = path.join(tmp, "example-app");
  git(tmp, "init", "-q", "-b", "main", repo);
  const trust = (level) => fs.writeFileSync(path.join(codexHome, "config.toml"), `approval_policy = "on-request"\n\n[projects.${JSON.stringify(repo)}]\ntrust_level = "${level}"\n`);
  trust("trusted");
  const codexEnv = { CODEX_THREAD_ID: "t", CODEX_HOME: codexHome };
  const words = ["roborepo", "plans", "save", "draft.md"];
  const advice = (options) => codexBlockedAdvice({ kind: "write", primary: repo, commandWords: words, command: words.join(" "), hookApproved: true, env: codexEnv, ...options });

  // ---- nothing blocked: the command goes ahead
  assert.equal(sandboxPreflight({ cwd: repo, commandWords: ["plans", "save"], git: { worktrees: true }, env: codexEnv }), null, "a writable repo is not blocked");
  assert.equal(sandboxHarnessRunning(codexEnv), true, "Codex is recognised by the variable its provider names");
  assert.equal(sandboxHarnessRunning({}), false);

  // ---- a folder that cannot be looked into blocks too, rather than counting as missing
  {
    const unreadable = { lstatSync: (target) => { if (target.endsWith(`${path.sep}refs`)) throw Object.assign(new Error("denied"), { code: "EACCES" }); return fs.lstatSync(target); }, accessSync: fs.accessSync };
    assert.deepEqual(unwritablePaths([path.join(repo, ".git", "refs")], { fsApi: unreadable }), [path.join(repo, ".git", "refs")]);
  }
  // ---- a command that contacts a remote also writes FETCH_HEAD in the Git folder, and the command
  // shown keeps each argument whole
  if (process.getuid?.() !== 0) {
    const gitFolder = path.join(repo, ".git");
    fs.chmodSync(gitFolder, 0o555);
    try {
      assert.equal(sandboxPreflight({ cwd: repo, commandWords: ["plans", "save"], git: {}, env: {} }), null, "a read-only Git folder alone does not block a command that only writes refs");
      const fetching = sandboxPreflight({ cwd: repo, commandWords: ["delivery", "fetch", "origin"], git: {}, remote: "origin", env: {} });
      assert.deepEqual(fetching?.blocked, [gitFolder], "a fetch needs the Git folder for FETCH_HEAD");
      const spaced = sandboxPreflight({ cwd: repo, commandWords: ["delivery", "commit", "--message-file", "/tmp/a b.txt", "--", "x.txt"], git: { index: true }, env: {} });
      assert.match(spaced.next.text, /roborepo delivery commit --message-file '\/tmp\/a b\.txt' -- x\.txt/, spaced.next.text);
    } finally {
      fs.chmodSync(gitFolder, 0o755);
    }
  }

  // ---- an unwritable Git folder blocks before any change
  if (process.getuid?.() !== 0) {
    const refs = path.join(repo, ".git", "refs");
    fs.chmodSync(refs, 0o555);
    try {
      const block = sandboxPreflight({ cwd: repo, commandWords: ["plans", "save", "draft.md"], git: {}, env: codexEnv });
      assert.ok(block, "a read-only .git/refs blocks the command");
      assert.equal(block.code, SANDBOX_BLOCKED);
      assert.deepEqual(block.blocked, [refs]);
      assert.equal(block.harness, "Codex");
      const text = formatSandboxBlock(block);
      assert.match(text, /^Blocked by the Codex sandbox\. Nothing was changed\.$/m);
      assert.match(text, /^Repo: {5}example-app \(/m);
      assert.match(text, /^Blocked: {2}\.git\/refs$/m, "paths inside the repo are shown relative to it");
      assert.match(text, /^Next: {5}Agent: Run this exact command again with require_escalated\. RoboRepo approves it\./m);
      const json = sandboxBlockJson(block);
      assert.equal(json.code, SANDBOX_BLOCKED);
      assert.equal(json.message, "Blocked by the Codex sandbox. Nothing was changed.");
      assert.equal(json.next.actor, "agent");
      const generic = sandboxPreflight({ cwd: repo, commandWords: ["plans", "save", "draft.md"], git: {}, env: {} });
      assert.equal(generic.harness, null);
      assert.match(formatSandboxBlock(generic), /^Blocked by the sandbox\. Nothing was changed\.$/m);
      assert.match(generic.next.text, /outside the sandbox/, "outside a known harness the advice is generic");
    } finally {
      fs.chmodSync(refs, 0o755);
    }
  }

  // ---- a reftable repo: its refs live in reftable/, which is checked too, and a block writes nothing
  const reftableRepo = path.join(tmp, "reftable-app");
  const reftableInit = spawnSync("git", ["init", "-q", "-b", "main", "--ref-format=reftable", reftableRepo], { encoding: "utf8", env: gitEnv });
  if (reftableInit.status === 0 && process.getuid?.() !== 0) {
    git(reftableRepo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "--allow-empty", "-m", "init");
    const tables = path.join(reftableRepo, ".git", "reftable");
    const before = fs.readdirSync(tables).sort();
    fs.chmodSync(tables, 0o555);
    try {
      const block = sandboxPreflight({ cwd: reftableRepo, commandWords: ["delivery", "commit"], git: { index: true }, env: codexEnv });
      assert.ok(block?.blocked.includes(tables), "a read-only reftable folder blocks the command up front");
      assert.deepEqual(fs.readdirSync(tables).sort(), before, "nothing was written");
    } finally {
      fs.chmodSync(tables, 0o755);
    }
  }

  // ---- remote checks: network off, then SSH while ~/.ssh is hidden
  assert.deepEqual(codexRemoteBlock({ remoteUrl: "https://example.com/a.git", env: { CODEX_SANDBOX_NETWORK_DISABLED: "1" } }), { kind: "network" });
  assert.deepEqual(codexRemoteBlock({ remoteUrl: "git@example.com:a/b.git", env: {}, secretsHidden: true }), { kind: "ssh" });
  assert.deepEqual(codexRemoteBlock({ remoteUrl: "ssh://git@example.com/a/b.git", env: {}, secretsHidden: true }), { kind: "ssh" });
  assert.equal(codexRemoteBlock({ remoteUrl: "git@example.com:a/b.git", env: {}, secretsHidden: false }), null, "SSH works when the keys are readable");
  assert.equal(codexRemoteBlock({ remoteUrl: "https://example.com/a.git", env: {} }), null);
  assert.deepEqual(codexRemoteBlock({ remoteUrl: "example.com:a/b.git", env: {}, secretsHidden: true }), { kind: "ssh" }, "an scp-like remote with no user is SSH");
  assert.equal(codexRemoteBlock({ remoteUrl: "C:\\repos\\a.git", env: {}, secretsHidden: true }), null, "a Windows drive path is not SSH");
  for (const local of ["/srv/git/a.git", "file:///srv/git/a.git", "../a.git"]) {
    assert.equal(codexRemoteBlock({ remoteUrl: local, env: { CODEX_SANDBOX_NETWORK_DISABLED: "1" } }), null, `${local} needs no network`);
  }
  git(repo, "remote", "add", "origin", "git@example.com:a/b.git");
  const ssh = sandboxPreflight({ cwd: repo, commandWords: ["delivery", "fetch", "origin"], git: {}, remote: "origin", env: codexEnv });
  assert.equal(ssh?.kind, "ssh", "a fetch over SSH under Codex is stopped up front");
  assert.equal(sandboxPreflight({ cwd: repo, commandWords: ["delivery", "fetch", "origin"], git: {}, remote: "origin", env: {} }), null, "an SSH remote from a person's terminal is not refused");

  // ---- advice, in order: network, SSH, approvals off, an always-allow rule, untrusted, escalate
  assert.equal(advice({ kind: "network" }).actor, "user");
  assert.match(advice({ kind: "network" }).text, /GitHub agent identity/);
  assert.match(advice({ kind: "ssh" }).text, /HTTPS address/);
  fs.writeFileSync(path.join(codexHome, "config.toml"), `approval_policy = "never"\n\n[projects.${JSON.stringify(repo)}]\ntrust_level = "trusted"\n`);
  assert.match(advice().text, /approvals are off/);
  trust("trusted");
  fs.writeFileSync(path.join(codexHome, "rules", "default.rules"), 'prefix_rule(pattern=["roborepo", "plans"], decision="allow")\n');
  const rule = advice();
  assert.equal(rule.actor, "user");
  assert.match(rule.text, /Remove `prefix_rule\(pattern=\["roborepo", "plans"\], decision="allow"\)` from .*default\.rules \(line 1\)/);
  fs.rmSync(path.join(codexHome, "rules", "default.rules"));
  trust("untrusted");
  assert.match(advice().text, /^Trust this repo in Codex/);
  assert.match(advice({ hookApproved: false }).text, /Codex asks the user to approve it/, "a command the hook never approves skips the trust step");
  trust("trusted");
  const escalate = advice();
  assert.equal(escalate.actor, "agent");
  assert.match(escalate.text, /require_escalated\. RoboRepo approves it\./);
  assert.match(advice({ hookApproved: false }).text, /require_escalated\. Codex asks the user to approve it\./);

  // ---- through the CLI: the message names the whole command, and never promises an approval the
  // hook refuses (a folder flag)
  if (process.getuid?.() !== 0) {
    const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "cli", "main.mjs");
    git(repo, "remote", "set-url", "origin", path.join(tmp, "no-such-origin.git"));
    // A committed file and a linked worktree, so `move-edits` has an edit to move and a target.
    fs.writeFileSync(path.join(repo, "moved.txt"), "base\n");
    git(repo, "add", "moved.txt");
    git(repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "base");
    const target = path.join(tmp, "example-app-target");
    git(repo, "worktree", "add", "-q", "-b", "target", target);
    fs.writeFileSync(path.join(repo, "moved.txt"), "edit\n");
    const refs = path.join(repo, ".git", "refs");
    const worktreeRecords = path.join(repo, ".git", "worktrees");
    fs.mkdirSync(worktreeRecords, { recursive: true });
    fs.chmodSync(refs, 0o555);
    fs.chmodSync(worktreeRecords, 0o555);
    try {
      const cliRun = (args) => spawnSync(process.execPath, [cli, ...args], { cwd: repo, encoding: "utf8", env: { ...gitEnv, ...codexEnv } });
      fs.writeFileSync(path.join(codexHome, "config.toml"), `approval_policy = "never"\n\n[projects.${JSON.stringify(repo)}]\ntrust_level = "trusted"\n`);
      const commitBlock = cliRun(["delivery", "commit", "--message-file", "/tmp/m.txt", "--", "a.txt", "b.txt"]);
      assert.equal(commitBlock.status, 1);
      assert.match(commitBlock.stderr, /Run `roborepo delivery commit --message-file \/tmp\/m\.txt -- a\.txt b\.txt` in your own terminal/, `the command shown keeps its paths\n${commitBlock.stderr}`);
      // The delivery command writes Git data in both forms: a worktree with --branch, and the index
      // and shared Git folder a merge or fast-forward writes without it.
      for (const args of [["delivery", "next"], ["delivery", "next", "--branch", "feat-x"]]) {
        const nextBlock = cliRun(args);
        assert.equal(nextBlock.status, 1, `a blocked ${args.join(" ")} exits 1\n${nextBlock.stdout}${nextBlock.stderr}`);
        assert.match(nextBlock.stderr, /Blocked by the Codex sandbox/);
        assert.match(nextBlock.stderr, new RegExp(`roborepo ${args.join(" ")}`), "the message names the whole command");
        assert.doesNotMatch(nextBlock.stdout, /^next: /m, "and no next action is printed");
        assert.equal(JSON.parse(cliRun([...args, "--json"]).stdout).error.code, SANDBOX_BLOCKED);
      }
      // A blocked move prints the block, exits 1, and leaves the edit and the stash untouched.
      for (const json of [false, true]) {
        const moveBlock = cliRun(["delivery", "move-edits", "--to", target, ...(json ? ["--json"] : []), "--", "moved.txt"]);
        assert.equal(moveBlock.status, 1, `a blocked move exits 1\n${moveBlock.stdout}${moveBlock.stderr}`);
        if (json) assert.equal(JSON.parse(moveBlock.stdout).error.code, SANDBOX_BLOCKED);
        else assert.match(moveBlock.stderr, /Blocked by the Codex sandbox/);
        assert.equal(fs.readFileSync(path.join(repo, "moved.txt"), "utf8"), "edit\n", "the edit stays in this checkout");
        assert.equal(git(repo, "stash", "list"), "", "no stash entry is made");
      }
      trust("trusted");
      const initBlock = cliRun(["plans", "init", "--repo-name", "other", "--json"]);
      assert.equal(initBlock.status, 1);
      const next = JSON.parse(initBlock.stdout).error.next;
      assert.equal(next.actor, "agent");
      assert.match(next.text, /Codex asks the user to approve it/, "a folder flag is not promised the hook's approval");
      assert.doesNotMatch(next.text, /RoboRepo approves it/);
      // A word the hook refuses (a space, brackets, a comma) needs quoting, so the hook never approves it.
      for (const pathWord of ["app/[id]/page.tsx", "my file.txt", "a,b.txt"]) {
        const quotedBlock = cliRun(["delivery", "commit", "--json", "--message-file", "/tmp/m.txt", "--", pathWord]);
        assert.equal(quotedBlock.status, 1);
        const quotedNext = JSON.parse(quotedBlock.stdout).error.next;
        assert.match(quotedNext.text, /Codex asks the user to approve it/, `${pathWord} is not promised the hook's approval`);
        assert.doesNotMatch(quotedNext.text, /RoboRepo approves it/);
      }
    } finally {
      fs.chmodSync(refs, 0o755);
      fs.chmodSync(worktreeRecords, 0o755);
    }
  }

  console.log("sandbox-preflight-check: ok");
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
