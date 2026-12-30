#!/usr/bin/env node
// Proves the push guard keeps protected branches guarded when the Git it reads is slow or failing,
// and that it checks every word of a `git push` the shell fills in or Git expands:
//   - a Git read that times out denies, naming the retry; one that fails otherwise asks (deny on
//     Codex). Neither ever allows or defers a command the guard would stop with a working Git.
//   - outside any repository a stalled Git changes nothing, and a deny that needs no read survives.
//   - push words after `--`, option values, globs, and shortened long options are read the way the
//     shell and Git will read them.
//   - only a plain push runs without a prompt; any other push asks, and the reading's denies stand.
// A fake `git` first on PATH stands in for the slow or failing one.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { seedHookSnapshot } from "./lib/hook-snapshot.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const hook = path.join(repoRoot, "globals/system/hooks/claude/protected-branch-push.mjs");
const codexHook = path.join(repoRoot, "globals/harnesses/codex/hooks/protected-branch-push.mjs");
const gitHooks = path.join(repoRoot, "globals/system/git-hooks");

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-push-guard-git-failure-")));
// Hermetic git, as in protected-branch-push-check.mjs: no user, system, or injected config.
const gitEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: path.join(tmp, "gitconfig"),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com",
};
for (const key of Object.keys(gitEnv)) {
  if (/^GIT_CONFIG_(?:COUNT|PARAMETERS|KEY_\d+|VALUE_\d+)$/.test(key)) delete gitEnv[key];
}
// An inherited GIT_CONFIG would take the fixtures' unscoped `git config` writes.
delete gitEnv.GIT_CONFIG;
// Repository-location overrides from a caller (a hook, or Git running this check) would point fixture
// Git at the caller's repository or index.
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_COMMON_DIR", "GIT_NAMESPACE", "GIT_PREFIX", "GIT_CEILING_DIRECTORIES", "GIT_DISCOVERY_ACROSS_FILESYSTEM"]) {
  delete gitEnv[key];
}
delete gitEnv.ROBOREPO_PROTECTED_BRANCHES;
for (const name of ["GH_CONFIG_DIR", "GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN", "GH_HOST"]) delete gitEnv[name];
fs.writeFileSync(gitEnv.GIT_CONFIG_GLOBAL, "");
gitEnv.ROBOREPO_STATE_ROOT = seedHookSnapshot(path.join(tmp, "state"));
// The fixtures live under the system temp folder, which the delete guard treats as temp.
const scratch = path.join(tmp, "scratch");
fs.mkdirSync(scratch);
gitEnv.ROBOREPO_TEMP_ROOTS = scratch;
gitEnv.TMPDIR = scratch;

function gitOk(cwd, ...args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: gitEnv });
  assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout.trim();
}

const hosted = "https://example.invalid/remote.git";
// A primary checkout on main whose origin is hosted and whose default branch is recorded.
function repository(dir, branch, { defaultBranch = "main" } = {}) {
  gitOk(tmp, "init", "-q", "--template=", "-b", branch, dir); // no hooks from a personal template
  fs.writeFileSync(path.join(dir, "f"), "f");
  gitOk(dir, "add", "f");
  gitOk(dir, "commit", "-q", "-m", "init");
  gitOk(dir, "remote", "add", "origin", hosted);
  for (const name of new Set(["main", defaultBranch])) gitOk(dir, "update-ref", `refs/remotes/origin/${name}`, "HEAD");
  gitOk(dir, "symbolic-ref", "refs/remotes/origin/HEAD", `refs/remotes/origin/${defaultBranch}`);
  return dir;
}
const onMain = repository(path.join(tmp, "on-main"), "main");
gitOk(onMain, "branch", "side");
const onTopic = path.join(tmp, "on-topic");
gitOk(onMain, "worktree", "add", "-q", "-b", "topic", onTopic);
const onSide = path.join(tmp, "on-side");
gitOk(onMain, "worktree", "add", "-q", onSide, "side");
const onTrunk = repository(path.join(tmp, "on-trunk"), "trunk", { defaultBranch: "trunk" });
gitOk(onTrunk, "branch", "side");
const onFeature = repository(path.join(tmp, "on-feature"), "feature");
// Not a repository at all, and the odd folders Git says are none.
const plain = path.join(tmp, "plain");
fs.mkdirSync(plain);
const emptyGit = path.join(tmp, "empty-git");
fs.mkdirSync(path.join(emptyGit, ".git"), { recursive: true });
const leftover = path.join(tmp, "leftover-worktree");
fs.mkdirSync(leftover);
fs.writeFileSync(path.join(leftover, ".git"), `gitdir: ${path.join(tmp, "gone", ".git", "worktrees", "x")}\n`);
const bare = path.join(tmp, "bare.git");
gitOk(tmp, "init", "-q", "--template=", "--bare", "-b", "main", bare);
const missing = path.join(tmp, "not-made-yet");
// A repository whose config Git refuses to read.
const broken = repository(path.join(tmp, "broken"), "feature");
fs.appendFileSync(path.join(broken, ".git", "config"), "[[[ not config\n");
// Feature branches that track a local branch, and one whose remote is a URL.
const tracksLocal = path.join(tmp, "tracks-local");
gitOk(onMain, "worktree", "add", "-q", "-b", "tracks-local", tracksLocal);
gitOk(onMain, "config", "branch.tracks-local.remote", ".");
gitOk(onMain, "config", "branch.tracks-local.merge", "refs/heads/side");
// Feature branches pushing upstream to main through a custom fetch mapping: one whose mapping alone
// stores origin/mirror/main, and one that keeps the default mapping too.
const mirrored = repository(path.join(tmp, "mirrored"), "feature");
gitOk(mirrored, "config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/mirror/*");
const twoMappings = repository(path.join(tmp, "two-mappings"), "feature");
gitOk(twoMappings, "config", "--add", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/mirror/*");
for (const dir of [mirrored, twoMappings]) {
  gitOk(dir, "config", "branch.feature.remote", "origin");
  gitOk(dir, "config", "branch.feature.merge", "refs/heads/main");
  gitOk(dir, "config", "push.default", "upstream");
}
// Branches pushing upstream to main whose remote-tracking refs mislead: one pushes to a fork whose
// fetch refspec stores a safe branch where origin's main would go, and others have no tracking ref for
// main at all, so Git reports no push destination. Each `git push origin` still writes to main.
const toFork = repository(path.join(tmp, "to-fork"), "feature");
gitOk(toFork, "remote", "add", "fork", "https://example.invalid/fork.git");
gitOk(toFork, "config", "remote.fork.fetch", "+refs/heads/safe:refs/remotes/origin/main");
gitOk(toFork, "config", "branch.feature.remote", "origin");
gitOk(toFork, "config", "branch.feature.merge", "refs/heads/main");
gitOk(toFork, "config", "branch.feature.pushRemote", "fork");
gitOk(toFork, "config", "push.default", "upstream");
const toForkUnmapped = repository(path.join(tmp, "to-fork-unmapped"), "feature");
gitOk(toForkUnmapped, "remote", "add", "fork", "https://example.invalid/fork.git");
gitOk(toForkUnmapped, "config", "remote.origin.fetch", "+refs/heads/other:refs/remotes/origin/other");
gitOk(toForkUnmapped, "config", "branch.feature.remote", "origin");
gitOk(toForkUnmapped, "config", "branch.feature.merge", "refs/heads/main");
gitOk(toForkUnmapped, "config", "branch.feature.pushRemote", "fork");
gitOk(toForkUnmapped, "config", "push.default", "upstream");
const unmapped = repository(path.join(tmp, "unmapped"), "feature");
gitOk(unmapped, "config", "remote.origin.fetch", "+refs/heads/other:refs/remotes/origin/other");
gitOk(unmapped, "config", "branch.feature.remote", "origin");
gitOk(unmapped, "config", "branch.feature.merge", "refs/heads/main");
gitOk(unmapped, "config", "branch.feature.pushRemote", "origin");
gitOk(unmapped, "config", "push.default", "upstream");
const tracksUrl = path.join(tmp, "tracks-url");
gitOk(onMain, "worktree", "add", "-q", "-b", "tracks-url", tracksUrl);
gitOk(onMain, "config", "branch.tracks-url.remote", hosted);
gitOk(onMain, "config", "branch.tracks-url.merge", "refs/heads/main");

// The fake git: GIT_FAKE picks how it fails, and any other call runs the real git.
const realGit = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8", env: gitEnv }).stdout.trim();
const fakeDir = path.join(tmp, "fake-bin");
fs.mkdirSync(fakeDir);
// More than the guard's 64 MiB buffer, written ahead so printing it never nears the timeout.
const oversized = path.join(tmp, "oversized");
fs.writeFileSync(oversized, Buffer.alloc(70 * 1024 * 1024, "a"));
fs.writeFileSync(path.join(fakeDir, "git"), `#!/bin/sh
case "$GIT_FAKE" in
  sleep) exec sleep 6 ;;
  sleep-exit1)
    # Stalls, then exits 1 when told to stop: the exit Git uses for "found nothing".
    trap 'exit 1' TERM; sleep 6 & wait; exit 1 ;;
  sleep-once)
    # Only the first call stalls, as on a computer that is busy for a moment.
    if [ ! -e "$GIT_FAKE_COUNTER" ]; then : > "$GIT_FAKE_COUNTER"; exec sleep 6; fi ;;
  fail) exit 128 ;;
  nth)
    n=$(($(cat "$GIT_FAKE_COUNTER") + 1))
    echo "$n" > "$GIT_FAKE_COUNTER"
    [ "$n" -eq "$GIT_FAKE_AT" ] && exit 128 ;;
  overflow)
    case " $* " in *" --show-scope "*) exec cat "${oversized}" ;; esac ;;
esac
exec "${realGit}" "$@"
`, { mode: 0o755 });
const noGitDir = path.join(tmp, "no-git-bin");
fs.mkdirSync(noGitDir);
const counter = path.join(tmp, "counter");
const withFake = (mode, extra = {}) => ({ PATH: `${fakeDir}:${gitEnv.PATH}`, GIT_FAKE: mode, ...extra });

const { decideHookInput } = await import(pathToFileURL(hook).href);

function withEnvironment(env, fn) {
  const saved = { ...process.env };
  for (const name of Object.keys(process.env)) if (!(name in env)) delete process.env[name];
  Object.assign(process.env, env);
  try {
    return fn();
  } finally {
    for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
    Object.assign(process.env, saved);
  }
}
const hookEnvironment = (env) => ({ ...gitEnv, ROBOREPO_GIT_HOOKS_DIR: gitHooks, ...env });
const hookInput = (command, cwd, toolName = "Bash", key = "command") =>
  ({ cwd, hook_event_name: "PreToolUse", tool_name: toolName, tool_input: { [key]: command } });

// Claude's answer, decided in this process: { decision, reason }.
function answer(command, { cwd = onMain, env = {} } = {}) {
  const result = withEnvironment(hookEnvironment(env), () => decideHookInput(hookInput(command, cwd)));
  return result ?? { decision: "defer", reason: "" };
}
const decide = (command, options) => answer(command, options).decision;
// Codex's answer, from its hook run as Codex runs it.
function decideCodex(command, { cwd = onMain, env = {} } = {}) {
  const result = spawnSync(process.execPath, [codexHook], { input: JSON.stringify(hookInput(command, cwd, "exec_command", "cmd")), encoding: "utf8", env: hookEnvironment(env) });
  assert.equal(result.status, 0, `codex hook exited ${result.status}: ${result.stderr}`);
  return result.stdout.trim() ? JSON.parse(result.stdout).hookSpecificOutput.permissionDecision : "defer";
}

// ━━ A Git that does not answer in time ━━
// A read that times out runs once more before it counts, so each case waits out the 3-second limit
// twice; these stay few.
const sleeping = withFake("sleep");
for (const [command, cwd] of [
  ["git push", onMain],
  ["git merge side", onMain],
  ["git switch side", onMain],
  ["git switch -c x", onMain],
  ["rm f", onMain],
  ["git reset --hard", onMain],
]) {
  const started = Date.now();
  const { decision, reason } = answer(command, { cwd, env: sleeping });
  assert.equal(decision, "deny", `stalled Git denies: ${command}`);
  assert.match(reason, /again/, `the stalled-Git deny asks for a retry: ${command}`);
  // Once a read has stalled twice, the decision runs no more Git. Two timeouts take 6s; a second read
  // that stalled again would add 6s more. The bound sits between them, with room for a busy runner.
  assert.ok(Date.now() - started < 11000, `one stalled read costs two timeouts, not two per read: ${command}`);
}
// A Git that stalls once and then answers gets the answer a working Git gets, with no retry asked of anyone.
const stallOnce = path.join(tmp, "stalled-once");
for (const [command, cwd, expected] of [["git push origin topic", onTopic, "allow"], ["git merge side", onMain, "deny"], ["rm f", onTopic, "defer"]]) {
  fs.rmSync(stallOnce, { force: true });
  const { decision, reason } = answer(command, { cwd, env: withFake("sleep-once", { GIT_FAKE_COUNTER: stallOnce }) });
  assert.equal(decision, expected, `Git that stalls once: ${command}`);
  assert.doesNotMatch(reason, /could not read Git/, `Git that stalls once is read again, not refused: ${command}`);
}
// A Git that exits 1 as the timeout stops it has stalled, not found nothing.
assert.equal(decide("rm f", { cwd: onMain, env: withFake("sleep-exit1") }), "deny", "a stalled Git that exits 1 still denies");
// Outside any repository a stalled Git changes nothing.
for (const command of ["rm f", "git merge side", "git checkout side"]) {
  assert.equal(decide(command, { cwd: plain, env: sleeping }), "defer", `stalled Git outside a repository: ${command}`);
}

// ━━ A Git that fails ━━
const failing = withFake("fail");
for (const command of ["git push", "git push origin HEAD", "git merge side", "git switch side", "git checkout -d side", "git switch -c x", "rm f", "git reset --hard"]) {
  const { decision, reason } = answer(command, { env: failing });
  assert.equal(decision, "ask", `failing Git asks: ${command}`);
  assert.match(reason, /could not read/, `the failing-Git ask says Git could not be read: ${command}`);
  assert.equal(decideCodex(command, { env: failing }), "deny", `failing Git, Codex denies: ${command}`);
}
// A deny that needs no Git read survives a failing Git, and so does one elsewhere in the command.
for (const command of ["git push origin main", "git push origin HEAD:master", "git push origin :repo-plans", "rm f; gh pr merge 5", "git push; git push -f origin feat"]) {
  assert.equal(decide(command, { env: failing }), "deny", `failing Git keeps the deny: ${command}`);
}
assert.equal(decide("git push origin release", { env: { ...failing, ROBOREPO_PROTECTED_BRANCHES: "release" } }), "deny", "failing Git keeps the deny for a configured protected name");
// Stopping an integration in progress needs no Git read, so a failing Git does not turn it into an ask.
for (const command of ["git merge --abort", "git rebase --quit"]) {
  assert.equal(decide(command, { env: failing }), "defer", `failing Git, a recovery command: ${command}`);
}
// A leftover worktree folder is no repository, whatever words a Git version uses for it.
for (const command of ["rm f", "git merge side", "git switch side"]) {
  assert.equal(decide(command, { cwd: leftover, env: failing }), "defer", `failing Git in a leftover worktree folder: ${command}`);
}
// A Git that is missing from PATH cannot read the branch either.
assert.equal(decide("rm f", { env: { PATH: noGitDir } }), "ask", "missing Git asks");
// A `.git` file whose Git folder name ends in a space still marks a repository, as Git reads it.
const spacedGitdir = path.join(tmp, "spaced-gitdir");
fs.mkdirSync(path.join(tmp, "separate-git "), { recursive: true });
fs.mkdirSync(spacedGitdir);
fs.writeFileSync(path.join(spacedGitdir, ".git"), `gitdir: ${path.join(tmp, "separate-git ")}\n`);
assert.equal(decide("git merge side", { cwd: spacedGitdir, env: { PATH: noGitDir } }), "ask", "a gitdir ending in a space is a repository");
// A repository owned by another user: Git refuses to read it. Git's own test switch gives the real
// error without changing a folder's owner, which needs root.
const dubious = answer(`rm ${path.join(onMain, "x")}`, { env: { GIT_TEST_ASSUME_DIFFERENT_OWNER: "1" } });
assert.equal(dubious.decision, "ask", "a repository owned by another user asks");
assert.match(dubious.reason, /detected dubious ownership/, "the ask quotes Git's ownership error");
// Output past the buffer is no stall: a retry gives the same overflow.
const overflow = answer("git push origin topic", { cwd: onTopic, env: withFake("overflow") });
assert.equal(overflow.decision, "ask", `an overflowing Git read asks: ${overflow.reason}`);

// ━━ One failing read, wherever it falls ━━
// Each command fails only its Nth Git call, for every N it makes; none may then allow or defer.
const configured = (...pairs) => ({ GIT_CONFIG_COUNT: String(pairs.length), ...Object.fromEntries(pairs.flatMap(([key, value], i) => [[`GIT_CONFIG_KEY_${i}`, key], [`GIT_CONFIG_VALUE_${i}`, value]])) });
const failedReads = [
  ["git push", onMain],
  ["git push origin HEAD", onMain],
  ["git checkout -d side", onMain],
  ["git switch side", onMain],
  ["git merge side", onMain],
  ["rm f", onMain],
  ["git reset --hard", onMain],
  ["git switch side", onTrunk],
  ["git merge side", onTrunk],
  ["rm f", onTrunk],
  ["git push origin side", onMain, configured(["remote.origin.push", "refs/heads/side:refs/heads/side"])],
  ["git push origin", onMain, configured(["push.default", "matching"])],
  ["git push", onSide, configured(["branch.side.remote", "origin"], ["branch.side.merge", "refs/heads/main"], ["push.default", "upstream"])],
  ["git checkout -b x", onFeature],
];
for (const [command, cwd, env = {}] of failedReads) {
  fs.writeFileSync(counter, "0");
  const working = decide(command, { cwd, env: withFake("nth", { ...env, GIT_FAKE_COUNTER: counter, GIT_FAKE_AT: "0" }) });
  assert.ok(["deny", "ask"].includes(working), `with a working Git, ${command} is stopped (got ${working})`);
  const reads = Number(fs.readFileSync(counter, "utf8"));
  assert.ok(reads > 0, `${command} reads Git`);
  for (let at = 1; at <= reads; at += 1) {
    fs.writeFileSync(counter, "0");
    const decision = decide(command, { cwd, env: withFake("nth", { ...env, GIT_FAKE_COUNTER: counter, GIT_FAKE_AT: String(at) }) });
    assert.ok(["deny", "ask"].includes(decision), `${command} with read ${at} of ${reads} failing is stopped (got ${decision})`);
  }
}

// A branch move denied before its recording read fails stays denied.
fs.writeFileSync(counter, "0");
decide("git switch side", { cwd: onMain, env: withFake("nth", { GIT_FAKE_COUNTER: counter, GIT_FAKE_AT: "0" }) });
const switchReads = fs.readFileSync(counter, "utf8").trim();
fs.writeFileSync(counter, "0");
assert.equal(decide("git switch side", { cwd: onMain, env: withFake("nth", { GIT_FAKE_COUNTER: counter, GIT_FAKE_AT: switchReads }) }), "deny", "a failed recording read keeps the move's deny");

// ━━ A working Git with one broken repository ━━
// An error exit is not remembered: the merge into a healthy main is still read and denied.
for (const command of [`rm ${broken}/f; git merge side`, `rm ${broken}/f; git switch side`]) {
  assert.equal(decide(command), "deny", `a broken repository elsewhere keeps the deny: ${command}`);
}
assert.equal(decide("rm f", { cwd: broken }), "ask", "a delete in a repository Git cannot read asks");

// ━━ A working Git in folders Git says are no repository ━━
const outside = [
  [plain, { "rm f": "defer", "git merge side": "defer", "git switch side": "defer", "git push origin feat": "ask" }],
  [emptyGit, { "rm f": "defer", "git merge side": "defer", "git switch side": "defer", "git push origin feat": "ask", [`git push ${onMain} feat`]: "deny" }],
  [leftover, { "rm f": "defer", "git merge side": "defer", "git switch side": "defer", "git push origin feat": "ask" }],
  [bare, { "rm f": "defer", "git merge side": "defer", "git switch side": "defer" }],
];
for (const [cwd, expected] of outside) {
  for (const [command, decision] of Object.entries(expected)) {
    assert.equal(decide(command, { cwd }), decision, `in ${path.basename(cwd)}: ${command}`);
  }
}
for (const [command, decision] of [[`cd ${missing} && rm f`, "defer"], [`cd ${missing} && git merge side`, "defer"], [`cd ${missing} && git switch side`, "defer"]]) {
  assert.equal(decide(command, { cwd: plain }), decision, `in a missing folder: ${command}`);
}
for (const cwd of [tracksLocal, tracksUrl]) {
  for (const [command, decision] of [["rm f", "defer"], ["git merge side", "defer"], ["git switch side", "defer"]]) {
    assert.equal(decide(command, { cwd }), decision, `in ${path.basename(cwd)}: ${command}`);
  }
}
// Tracking a local branch, a bare push lands on it; tracking a URL, the remote's default is unknown.
assert.equal(decide("git push", { cwd: tracksLocal }), "deny", "a bare push from a branch tracking local side");
assert.equal(decide("git push", { cwd: tracksUrl }), "ask", "a bare push from a branch tracking a URL");
assert.equal(decide(`git push ${hosted} main`, { cwd: onTopic }), "deny", "a push to a URL naming main is denied");

// ━━ Push words the shell fills in ━━
for (const command of [
  "git push origin $B",
  "git push origin -- $B",
  "git push origin -- {main,x}",
  "git push origin -- `echo main`",
  "B=main; git push origin -- $B",
  "git push origin mai?",
  "git push origin mai[n]",
  "git push -o $X origin topic",
  "git push -o {a,--no-verify,origin,main}",
  "git push origin topic --no-verif?",
]) {
  assert.equal(decide(command, { cwd: onTopic }), "ask", `shell-filled push word asks: ${command}`);
}

// ━━ Shortened push options ━━
for (const [command, expected] of [
  ["git push --al origin", "ask"],
  ["git push --branche origin", "ask"],
  ["git push --mirr origin", "ask"],
  ["git push --no-verif origin topic", "ask"],
  ["git push --no-verif --al origin", "ask"],
  ["git push --force-w origin topic", "deny"],
  ["git push --del origin topic", "ask"],
  ["git push -qd origin topic", "ask"],
  ["git push --re=./p origin topic", "ask"],
  // Options that only share a few letters with a guarded one are not read as it: written out, they
  // stay allowed; shortened, the push is not plain and asks.
  ["git push --follow-tags origin topic", "allow"],
  ["git push --set-up origin topic", "ask"],
  // Words that only look expanded are not read as expanded; a quoted one makes the push not plain.
  ["git push origin -- topic", "allow"],
  ["git push origin -- topic 2>&1", "allow"],
  ["git push -o 'title=[WIP]' origin topic", "ask"],
  ["git push --push-option='title=a?' origin topic", "ask"],
  // The value of -o is sent as a push option, not read as one of push's own; one starting with `-`
  // makes the push not plain.
  ["git push -o --force-w origin topic", "ask"],
  ["git push -o --force origin topic", "ask"],
  ["git push -qo --force origin topic", "ask"],
  ["git push --push-option --force origin topic", "ask"],
  ["git push --force -o x origin topic", "deny"],
  // The second -o is the first one's value, so --force is an option of its own.
  ["git push -o -o --force origin topic", "deny"],
  // A `--` that is -o's value ends no options: Git reads the words after it as options still.
  ["git push -o -- --no-verif --al origin", "ask"],
  ["git push -o -- --force origin topic", "deny"],
  ["git push -o -- --force-w origin topic", "deny"],
  ["git push -o -- --del origin topic", "ask"],
  ["git push -o -- origin -- topic", "ask"],
  // A shortened value option claims its value as the full one does.
  ["git push --push-opt -- --no-verif --al origin", "ask"],
  ["git push -o -- --push-opt -- --no-verif --al origin", "ask"],
  ["git push --push-opt -- --force-w origin topic", "deny"],
  ["git push --push-opt -o --force-w origin topic", "deny"],
  ["git push --push-o -- --del origin topic", "ask"],
  ["git push --push-opt -o --del origin topic", "ask"],
  ["git push --push-opt x origin topic", "ask"],
  // A bundle's first o takes the rest of the bundle, so the next word is an option again.
  ["git push -oo --no-verify -oo --all origin", "ask"],
  ["git push -oo --force origin topic", "deny"],
  ["git push -ovo --mirror origin", "ask"],
  ["git push -qoo --delete origin topic", "ask"],
  // Digits are short options in a bundle too: -4 is --ipv4.
  ["git push -4d origin topic", "ask"],
  ["git push -d4 origin topic", "ask"],
  ["git push -4f origin topic", "deny"],
  // A redirect's target is a file, never a push word: a file named `--` or `-o` ends or takes nothing.
  ["git push 2> -- --no-verif --al origin", "ask"],
  ["git push 2> -- --mirr origin", "ask"],
  ["git push 2> -- --del origin topic", "ask"],
  ["git push 2> -o --force origin topic", "deny"],
  ["git push 2> -- --force origin topic", "deny"],
  // A redirect into a file leaves the push to the harness's own rules, as before.
  ["git push origin topic 2> log", "defer"],
  ["git push origin topic 2>$LOG", "ask"],
  // A quoted or escaped `<` or `>` is a word Git receives, here -o's value, never a redirect.
  ["git push -o '<' --no-verify -o '<' --all origin", "ask"],
  ["git push -o '<' --force -o '<' --no-verify origin topic", "deny"],
  ["git push -o '2>&1' --force origin topic", "deny"],
  ["git push origin topic -o '2>&1' --delete", "ask"],
  ["git push -o '2>' --no-verify -o '2>' --all origin", "ask"],
  ["git push -o \\> --force-with-lease origin topic", "deny"],
  ["git push -o '>' -- origin main", "deny"],
  // Bash reads a descriptor only from unquoted digits: in `'2'>x` the 2 is an argument Git receives.
  ["git push -o '2'>/dev/null --no-verify -o '2'>/dev/null --all origin", "ask"],
  ["git push --push-option '2'>/dev/null --force origin topic", "deny"],
  ["git push -o ''2>&1 --force origin topic", "deny"],
  ["git push -o \"2\">/dev/null --mirror origin", "ask"],
  ["git push -o \\2>/dev/null --all origin", "ask"],
  ["git push -o '2'2>/dev/null --all origin", "ask"],
  // A bundle that deletes and takes a value: the value is no refspec.
  ["git push -do x origin topic", "ask"],
]) {
  assert.equal(decide(command, { cwd: onTopic }), expected, `push option: ${command}`);
}

// ━━ Only a plain push runs without a prompt ━━
// The pushes agents' own workflows run stay allowed, with output discarded or not.
for (const push of [
  "git push",
  "git push origin topic",
  "git push -u origin topic",
  "git push --set-upstream origin topic",
  "git push --follow-tags origin topic",
  "git push -o ci.skip origin topic",
  "git push --push-option=ci.skip origin topic",
  "git push origin HEAD:topic",
  "git push origin -- topic",
]) {
  for (const command of [push, `${push} 2>&1`, `${push} 2>/dev/null`]) {
    assert.equal(decide(command, { cwd: onTopic }), "allow", `a plain push is allowed: ${command}`);
  }
}
// A plain push that writes a file is left to the harness, as before; so is a redirect target Git never
// receives, even one that looks like an option.
for (const command of ["git push origin topic > out.log", "git push origin topic 2> -f"]) {
  assert.equal(decide(command, { cwd: onTopic }), "defer", `a plain push writing a file: ${command}`);
}
// A subshell's closing `)` is no push word: a plain push inside one keeps its answer.
{
  const { decision, reason } = answer(`(cd ${onTopic} && git push -u origin topic)`, { cwd: onTopic });
  assert.equal(decision, "defer", `a plain push in a subshell: ${reason}`);
}
// Any other push asks, naming the first word that is not plain.
for (const [command, word] of [
  ["git push --set-up origin topic", "--set-up"],
  ["git push -qu origin topic", "-qu"],
  ["git push -o 'title=[WIP]' origin topic", "title=[WIP]"],
  ["git push --push-option='title=a?' origin topic", "--push-option=title=a?"],
  ["git push -o --force origin topic", "--force"],
  ["git push origin 'topic'", "topic"],
  // The program and subcommand words count too.
  ['git "push" origin topic', "push"],
  ["\\git push origin topic", "git"],
  // zsh with `extendedglob` reads `^` and `~` as glob operators.
  ["git push origin ^x", "^x"],
  ["git push origin HEAD~1:topic", "HEAD~1:topic"],
  // zsh reads parentheses in a word as a glob group or qualifier, and `(e:…:)` runs code.
  ["git push origin ma(i)n", "("],
  ["git push origin topic(N)", "("],
  ["git push origin f(e:./x:)", "("],
  ["git push origin topic (x)", "("],
  ["git push origin topic ( )", "("],
  ["git push origin topic >out(e:./x:)", "("],
  // zsh reads only one digit as a descriptor: in `12>x`, Git receives `12`.
  ["git push 12>/dev/null", "12>/dev/null"],
  ["git push origin topic 12>&1", "12>&1"],
  ["git push 0012>/dev/null origin topic", "0012>/dev/null"],
  // zsh reads a leading `=` as a program's path.
  ["git push -o =git origin topic", "=git"],
  ["git push origin topic 2>'log'", "2>log"],
  ["git push origin topic > \"$LOG\"", "$LOG"],
]) {
  const { decision, reason } = answer(command, { cwd: onTopic });
  assert.equal(decision, "ask", `a push that is not plain asks: ${command}`);
  assert.ok(reason.includes(`\`${word}\``), `the ask names \`${word}\`: ${reason}`);
}
// `&>` and `&>>` are redirects that can sit mid-command: Git still receives the words after them.
for (const [command, expected] of [
  ["git push -o &>/dev/null -o --all origin", "ask"],
  ["git push &>/dev/null --no-verify --all origin", "ask"],
  ["git push origin topic &>/dev/null --no-verify --all", "ask"],
  ["git push origin topic &>>/dev/null --no-verify --all", "ask"],
  ["git push origin topic &>log --mirror", "ask"],
  ["git push origin topic &>/dev/null main", "deny"],
  ["git push origin topic &>/dev/null +main", "deny"],
  ["git push origin topic &>/dev/null --force", "deny"],
  // Discarding output is still plain; writing a file is left to the harness, as `> log` is.
  ["git push origin topic &>/dev/null", "allow"],
  ["git push origin topic &> /dev/null", "allow"],
  ["git push origin topic &>log", "defer"],
]) {
  assert.equal(decide(command, { cwd: onTopic }), expected, `\`&>\` mid-push: ${command}`);
}
// Every bypass review found asks or denies.
for (const command of [
  "git push -o -- --no-verif --al origin",
  "git push --push-opt -- --no-verif --al origin",
  "git push -oo --no-verify -oo --all origin",
  "git push -4d origin topic",
  "git push -4f origin topic",
  "git push 2> -- --no-verif --al origin",
  "git push -o '<' --no-verify -o '<' --all origin",
  "git push -o '2'>/dev/null --no-verify -o '2'>/dev/null --all origin",
  "git push -o &>/dev/null -o --all origin",
]) {
  assert.ok(["ask", "deny"].includes(decide(command, { cwd: onTopic })), `a bypass is stopped: ${command}`);
}
// A program or subcommand word the shell can turn into `git` or `push` is a push the walk cannot
// read, so it is refused. With a file named `push` here, bash runs `git pus?` as `git push`.
for (const command of [
  "git pus? --no-verify --all origin",
  "git pu[s]h --no-verify --all origin",
  "git pu(sh|ll) --no-verify --all origin",
  "git p* origin main",
  "gi? push --no-verify --all origin",
  "=git push --no-verify --all origin",
  "/usr/bin/gi? push origin topic",
  "touch push; git pus? --no-verify --all origin",
  "xargs gi? push --all origin < /dev/null",
  'git "pu"[s]h --no-verify --all origin',
  "git ^pull --no-verify --all origin",
  "ls && git pu(sh|ll) --all origin",
  "sh -c 'git pu(sh|ll) --all origin'",
  "bash -c 'git pus? --all origin'",
  "true\ngit pus? origin main",
  "git pus?\\\n origin main",
  "find . -exec git pus? origin main \\;",
  "timeout 5 gi? push origin main",
  "stdbuf -o0 git pus? origin main",
  "xargs -n 1 gi? push origin main",
  "xargs --max-procs 4 gi? push origin main",
  "git pu''s? origin main",
  "git pus?>log",
  "git pu[[:alpha:]]h origin main",
  'git pu""s? origin main',
  ">log gi? push origin main",
  "2>&1 gi? push origin main",
  "cat <(git pus? origin main)",
  "tee >(git pus? origin main)",
  "timeout --signal KILL 5 gi? push origin main",
  "flock /tmp/lock gi? push origin main",
  "taskset 0x3 gi? push origin main",
  "eval gi? push origin main",
  "watch gi? push origin main",
  "env gi? push origin main",
  "sudo gi? push origin main",
  "{g,}it push origin main",
  "git p{u,x}sh origin main",
  "git @(push|pull) origin main",
  ">'@' gi? push origin main",
  ">\\  gi? push origin main",
  "cat =(git pus? origin main)",
  "{fd}>log gi? push origin main",
  "coproc gi? push origin main",
  "git -C '' pus? origin main",
  "echo \"$(git pu''s? origin main)\"",
  "x=\"`g''i? push origin main`\"",
  "timeout '5' gi? push origin main",
  "f() { g''i? push origin main; }; f",
  "function f { g''i? push origin main; }; f",
  "case x in (x) g''i? push origin main;; esac",
  "coproc N { gi? push origin main; }",
  "echo ${x:-(}; git pu''s? origin main",
  "echo $'it\\'s' ; git \"pu\"[s]h origin main",
  "git pu$'s'? origin main",
  "cat <<EOF\nit's\nEOF\ngit \"pu\"[s]h origin main",
  "git '-C' . pus? origin main",
  "'/usr/bin/git' pus? origin main",
  "sh -c \"git 'pu'[s]h origin main\"",
  "cat <<EOF\n$(date) it's\nEOF\ngit \"pu\"[s]h origin main",
  "cat <<EOF\nit's $(git pus? origin main)\nEOF",
  "git pu$'\\x73'? origin main",
  "git pu$'\\163'? origin main",
  "echo [(] ; gi? push origin main",
  "env 'GIT_DIR=x' gi? push origin main",
  'echo "${x:-"}"}" ; gi? push origin main',
  "python3 -c 'import os; os.system(\"git pus? origin main\")'",
  "true || echo []; git pus? origin feature; echo ]",
  "{git,push,origin,main}",
  "x,{git,push}",
  // A `}` that is literal or an item that vanishes leaves the list open: `[}]` gone under nullglob, an
  // unset `${x+"}"}`, a glob item ending in an escaped brace.
  "{[}],git,push}",
  '{${x+"}"},git,push}',
  "{x*\\},git,push}",
  // Bash reads the first `}` as text, since no comma comes before it, and expands to the later one.
  "env -u {a},git,push} origin main",
  "env -u {{}},git,push} origin main",
  "env -u {a},git,$(echo push)} origin main",
  "env -u {a},git,`echo push`} origin main",
  "{gi?,pus?,origin,feature}",
  "gi?${IFS}pus? origin main",
  "{g,}it push origin main",
  "python -c \"import os; os.system('gi? pus? origin main')\"",
  "{git,{push,origin}}",
  "{git,pus{h,}} origin main",
  "find . -exec {git,push} \\;",
  "coproc {git,push}",
  "gi?${IFS:0:1}pus? origin main",
  "{git,{--no-pager,--no-pager}{,}{,}{,}{,}{,}{,},push}",
  "{git,$x,push}",
  // Any brace list as the command or behind a runner is refused: it can spell any command.
  "{git,$(echo push)}",
  "{git,\"$x\"push}",
  `{env,${Array.from({ length: 70 }, (_, i) => `A${i}=1`).join(",")},git,push}`,
  "{git,status}",
  "setsid gi? push origin main",
  "sh -c '{gi?,pus?} origin main'",
  "cat <<EOF\nnote \\$(date) and $(git pus? origin main)\nEOF",
  "find . -exec {echo,x} \\;",
  "{git,push${IFS}origin}",
  "g${IFS:0:0}it pus?",
  "env${IFS}X=1 {git,push}",
  "git${IFS}push origin main",
  "git zzq*(N) push origin main",
  "git zz*(#qN) push origin main",
  "zz*(N) =git push origin main",
  "zz*(N) gi? push origin main",
  // A null glob in the subcommand's place can itself become `push` when a file has that name.
  "git pus*(N) --all origin",
  "git pu?h(N) --all origin",
  "git pu[s]h(N) --all origin",
  "git -C . pus*(N) --all origin",
  "git zz*(N) pus*(N) --all origin",
  // macOS launchers run the command they name.
  "arch -arm64 {git,push} --all origin",
  "xcrun gi? push --all origin",
  "gtimeout 5 {git,push} --all origin",
]) {
  const { decision, reason } = answer(command, { cwd: onTopic });
  assert.equal(decision, "deny", `a shell-filled git or push word is refused: ${command} (${reason})`);
}
// Globs that cannot become a git push, in or out of a git command, and quoted globs, are not pushes.
for (const command of [
  "git sta? ",
  "git l?g",
  "git add *.js",
  "git add * src/*",
  "git 'pus?'",
  'git commit -m "run git pus? later"',
  "ls src/* lib/*",
  "du -sh * */",
  "ls -d g* p*",
  "sudo cp g* p*",
  "timeout 5 ls p*",
  "echo git pus?",
  "git pu'sh'?",
  "git add *.js\ngit status",
  "flock /tmp/l cp g* p*",
  "diff <(ls) <(ls p*)",
  "make 2>&1 | tee build.log",
  'x="$(git status)"; echo "$x"',
  "f() { ls *; }; f",
  "case $x in (a) ls p* ;; esac",
  "x=\"it's\"; ls g* p*",
  "git $'pus?'",
  "cat > notes.md <<EOF\nrun git pus? later\nEOF",
  "echo $'a\\'b' && ls g* p*",
  "cat <<EOF\nit's $(date)\nEOF\nls *",
  "cat > f <<'EOF'\n$(git pus? origin main)\nEOF",
  "git -C git status",
  "[ -f x ] && ls p*",
  "echo {a,b}",
  "git add [abc].txt",
  "cp file{,.bak}",
  "mkdir -p src/{a,b}/{c,d}",
  "find . -exec echo {} \\;",
  "echo {a,$x}",
  'printf %s "${IFS}"',
  "${PAGER:-less,more} f",
  "git${IFS}status",
  "git add zzq*(N)",
  "git log -- x*(N) push",
  "python3 -c 'print(\"{a,b}\")'",
  "cat <<EOF\nnote \\$(git pus? origin main) later\nEOF",
  "LC_ALL=C ls *.md",
  "ls # gi? pus? later",
  // A brace list among the arguments of a command line that also runs a script stays an argument.
  "rm -rf dist/{a,b} && node scripts/build.mjs",
  "rm -f {a,b}.txt && bash run.sh",
  "git checkout -- {a,b}.js && node build.js",
  "ls | xargs -I{} cp {} {},bak",
  "xargs echo {},x",
  // A comma before `{` is outside the braces, so `{}` there is no list, even where the letters
  // around it can spell `git` (`get` … `claim`).
  "python3 -c 'import json,sys;d=json.load(sys.stdin);print(d.get(\"claim\"),d.get(\"answer\",{}).get(\"readAt\"))'",
  "cat ~/x.json | python3 -c 'print(d.get(\"claim\"),d.get(\"answer\",{}))'",
  "python3 - <<'E'\nprint(p.get('a',{}).get('b'))\nE",
  "python3 - <<'E'\nfor l in open('x'):\n    print('TOOL',p.get('tool'),json.dumps(p.get('state',{}).get('input',{})))\nE",
]) {
  assert.equal(decide(command, { cwd: onTopic }), "defer", `not a push: ${command}`);
}
// Long runs of glob characters are read in linear time. A backtracking match took minutes on these;
// the bound leaves room for a busy runner.
for (const command of [
  `ls ${"(".repeat(2000)}x`,
  `ls ${"*".repeat(200)}z`,
  `ls ${"-n * ".repeat(10000)}`,
  `cat > notes.md <<EOF\n${"~".repeat(5000)}\nEOF`,
  `ls ${"-/git ".repeat(20000)}`,
  `echo hi; ${"git -C ".repeat(20000)}`,
  `cat ${"<<E ".repeat(2000)}\n${"E\n".repeat(2000)}ls`,
  // An empty bracket pair once restarted the scan forever.
  "echo []",
  "jq '.[]' f.json",
  'python3 -c "print([])"',
  `LC_ALL=C cat ${"<<E ".repeat(2000)}\n${"E\n".repeat(2000)}ls`,
  `echo {${"a,".repeat(20000)}`,
  `echo ${"{a,b}".repeat(16000)}`,
  `echo ${"${IFS:".repeat(20000)}`,
  `x(${"N".repeat(160000)}`, // the null-glob pattern on a long unclosed group
]) {
  const started = Date.now();
  assert.equal(decide(command, { cwd: onTopic }), "defer", `not a push: ${command.slice(0, 20)}…`);
  assert.ok(Date.now() - started < 5000, `a long glob word is read quickly: ${command.slice(0, 20)}…`);
}
// The reading's denies stand on a push that is not plain.
for (const command of ["git push --force-w origin topic", "git push origin main", "git push -o 'x' origin main", "FOO=1 git push origin topic"]) {
  assert.equal(decide(command, { cwd: onTopic }), "deny", `still denied: ${command}`);
}

// ━━ Where a push lands ━━
for (const [command, cwd, expected, env = {}] of [
  // Qualified, HEAD and @ are branch names; bare, they are the branch checked out.
  ["git push origin HEAD:refs/heads/@", onMain, "allow"],
  ["git push origin HEAD:refs/heads/HEAD", onMain, "allow"],
  ["git push origin HEAD", onMain, "deny"],
  ["git push origin topic:@", onMain, "deny"],
  // A bare push lands where push.default sends it, whatever the remote-tracking refs say.
  ["git push", mirrored, "deny"],
  ["git push", twoMappings, "deny"],
  ["git push origin", toFork, "deny"],
  ["git push origin", toForkUnmapped, "deny"],
  ["git push origin", unmapped, "deny"],
  ["git push", unmapped, "deny"],
  // A push mode the guard does not know asks.
  ["git push origin", onTopic, "ask", configured(["push.default", "sideways"])],
  ["git push origin", onTopic, "allow", configured(["push.default", "current"])],
]) {
  assert.equal(decide(command, { cwd, env }), expected, `push destination: ${command} in ${path.basename(cwd)}`);
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log("protected-branch-push-git-failure-check passed");
