#!/usr/bin/env node
// RoboRepo's OpenCode plugin (globals/harnesses/opencode/plugin/) against a stub OpenCode host and
// the real safeguards core: every row of the core-answer table and the guarded-request conditions,
// with and without the backstop and identity variables and with repo-write-boundary at ask and
// allow; outside-repo access from a read and from an edit; a core that crashes or hangs; the
// minimizer and agent-shell environment in shell.create.before; a failing sidecar hook; repo
// instructions; the session title; and the telemetry events.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { seedHookSnapshot } from "./lib/hook-snapshot.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const safeguards = path.join(repoRoot, "globals/system/safeguards");
const gitHooksDir = path.join(repoRoot, "globals/system/git-hooks");
const { bridgeDecision, runNodeScript } = await import(pathToFileURL(path.join(safeguards, "bridge.mjs")).href);
const { readShellCommand } = await import(pathToFileURL(path.join(safeguards, "push-guard.mjs")).href);
const { createRoborepoPlugin, repoInstructionFiles, findNode } = await import(pathToFileURL(path.join(repoRoot, "globals/harnesses/opencode/plugin/roborepo-plugin.mjs")).href);
const pluginEntry = (await import(pathToFileURL(path.join(repoRoot, "globals/harnesses/opencode/plugin/index.mjs")).href)).default;

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-opencode-plugin-")));
const home = path.join(tmp, "home");
const stateRoot = path.join(tmp, "state");
const scratch = path.join(home, "scratch");
fs.mkdirSync(scratch, { recursive: true });
const gitEnv = {
  GIT_CONFIG_GLOBAL: path.join(tmp, "gitconfig"), GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com",
};
fs.writeFileSync(gitEnv.GIT_CONFIG_GLOBAL, "");
// The core child inherits this environment, as it would inherit the OpenCode service's.
Object.assign(process.env, gitEnv, { HOME: home, ROBOREPO_STATE_ROOT: stateRoot, TMPDIR: path.join(tmp, "system-tmp") });
fs.mkdirSync(process.env.TMPDIR, { recursive: true });
for (const name of ["GIT_CONFIG_COUNT", "GH_CONFIG_DIR", "GH_TOKEN", "GITHUB_TOKEN", "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "ROBOREPO_TEMP_ROOTS"]) delete process.env[name];

function git(cwd, ...args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: process.env });
  assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
}
function repoOn(name, branch) {
  const remote = path.join(tmp, `${name}.git`);
  const dir = path.join(tmp, name);
  git(tmp, "init", "-q", "--bare", "-b", "main", remote);
  git(tmp, "init", "-q", "-b", "main", dir);
  git(dir, "commit", "-q", "--allow-empty", "-m", "init");
  git(dir, "remote", "add", "origin", remote);
  git(dir, "push", "-q", "origin", "main");
  git(dir, "remote", "set-head", "origin", "main");
  git(dir, "remote", "set-url", "origin", "https://example.invalid/remote.git");
  if (branch !== "main") git(dir, "switch", "-q", "-c", branch);
  return dir;
}
const work = repoOn("work", "feat");
const sibling = path.join(tmp, "work-sibling");
git(work, "worktree", "add", "-q", "-b", "other", sibling);
const protectedCheckout = repoOn("protected", "main");
fs.writeFileSync(path.join(work, "notes.txt"), "x");
fs.mkdirSync(path.join(work, "sub"), { recursive: true });

// The hook snapshot the core reads: the boundary bucket and the temporary locations.
const snapshot = path.join(stateRoot, "hook-snapshot", "manifests", "inventory");
fs.mkdirSync(snapshot, { recursive: true });
// The core reads the boundary from here and the plugin from its options; an install renders both
// from the same setting.
function writeSnapshot(boundary) {
  fs.writeFileSync(path.join(snapshot, "agent-permissions.json"), JSON.stringify({
    behaviors: ["repo-write-boundary", "read-files", "write-files", "read-scope", "write-scope"].map((id) => ({ id, bucket: id === "repo-write-boundary" ? boundary : "allow" })),
    temporaryLocations: [{ id: "scratch", harnesses: ["opencode"], paths: ["~/scratch"] }],
  }));
}
writeSnapshot("ask");

const backstop = { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.hooksPath", GIT_CONFIG_VALUE_0: gitHooksDir };
const botDir = path.join(stateRoot, "github-agent", "gh");
const identity = { ...backstop, GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_1: "include.path", GIT_CONFIG_VALUE_1: path.join(tmp, "bot.gitconfig"), GH_CONFIG_DIR: botDir, GH_TOKEN: "", GITHUB_TOKEN: "" };

const hooksFile = path.join(tmp, "hooks.json");
const recorded = path.join(tmp, "recorded.jsonl");
const recorder = `node -e "let s='';process.stdin.on('data',c=>s+=c).on('end',()=>require('fs').appendFileSync(${JSON.stringify(recorded).replace(/"/g, "'")},s+'\\n'))"`;
function writeSidecar(hooks) {
  fs.writeFileSync(hooksFile, JSON.stringify({ hooks }));
}
const minimizer = `node "${path.join(repoRoot, "globals/harnesses/codex/hooks/minimize-bash-output.mjs")}"`;

let putCalls = [];
const continued = [];
let removed = [];
let titleUpdates = [];
let sessionTitle;
const rendered = JSON.parse(fs.readFileSync(path.join(repoRoot, "generated/opencode/opencode.json"), "utf8")).plugins[0].options;
function plugin({ options = {}, env = backstop, boundary = "ask", coreDir = safeguards, timeLimitMs = 60000, cwd = work, parentID, continueSession = async (input) => { continued.push(input); }, log, runHook } = {}) {
  return createRoborepoPlugin({
    options: { ...rendered, env, repoWriteBoundary: boundary, temporaryLocations: ["~/scratch"], ...options },
    bridgeDecision,
    runScript: runNodeScript,
    coreDir,
    gitHooksDir,
    hooksFile,
    configFile: path.join(tmp, "opencode.json"),
    home,
    timeLimitMs,
    getSession: async () => ({ location: { directory: cwd }, ...(parentID ? { parentID } : {}), ...(sessionTitle ? { title: sessionTitle } : {}) }),
    updateSession: async (input) => { titleUpdates.push(input); },
    putInstruction: async (input) => { putCalls.push(input); },
    removeInstruction: async (input) => {
      removed.push(input);
      throw new Error("no such entry");
    },
    continueSession,
    log,
    runHook,
  }).hooks;
}

// The host's order for one shell call: the tool hook, shell.create.before, then the permission check.
let calls = 0;
async function shell(hooks, command, { effect = "ask", resources, cwd = work } = {}) {
  const id = `call-${(calls += 1)}`;
  await hooks["tool.execute.before"]({ tool: "shell", id, sessionID: "s1", input: { command } });
  const create = { command, cwd, env: {} };
  await hooks["shell.create.before"](create);
  const event = { sessionID: "s1", action: "shell", resources: resources ?? command.split(/\s*&&\s*/), source: { type: "tool", id }, effect };
  await hooks["permission.evaluate"](event);
  return { event, create };
}
async function outside(hooks, tool, resource, id = `${tool}-${resource}`) {
  await hooks["tool.execute.before"]({ tool, id, sessionID: "s1", input: {} });
  const event = { sessionID: "s1", action: "external_directory", resources: [resource], source: { type: "tool", id }, effect: "ask" };
  await hooks["permission.evaluate"](event);
  return event;
}

try {
  writeSidecar({ ShellRewrite: [{ matcher: "Bash", hooks: [{ type: "command", command: "exit 3" }, { type: "command", command: minimizer }] }] });

  // --- shell.create.before: environment and the minimizer, past a failing hook ---------------
  {
    const { create } = await shell(plugin(), "npm run lint", { effect: "allow" });
    // The rewrite's exact text is the minimizer's own (its check pins it); here it only has to be applied.
    assert.match(create.command, /^\{ npm run lint; echo "__rr_exit=\$\?"; \} 2>&1 \| /, "the minimizer rewrites the command, after a failing hook is skipped");
    assert.equal(create.env.GIT_CONFIG_KEY_0, "core.hooksPath", "the agent shell gets the backstop variables");
    await assert.rejects(plugin()["shell.create.before"]({ command: "vitest --watch", cwd: work, env: {} }), /--watch, --verbose and --debug are blocked/, "a minimizer deny stops the command");
  }

  // --- core answers -----------------------------------------------------------------------------
  {
    const hooks = plugin();
    assert.equal((await shell(hooks, "git push origin feat")).event.effect, "allow", "core allow on a verified push: allow");
    const main = (await shell(hooks, "git push origin main")).event;
    assert.equal(main.effect, "deny", "core deny: deny");
    assert.match(main.message, /roborepo/, "with RoboRepo's reason");
    assert.equal((await shell(hooks, "git push --all origin")).event.effect, "deny", "core ask: deny");
    assert.equal((await shell(hooks, "git status", { effect: "allow" })).event.effect, "allow", "core defer on an unguarded request: OpenCode's result stands");
    assert.equal((await shell(hooks, "git pull", { effect: "ask" })).event.effect, "ask", "core defer on an unguarded ask: the ask stands");
    assert.equal((await shell(hooks, "git push origin feat", { effect: "deny" })).event.effect, "deny", "the plugin never loosens a deny");
    assert.equal((await shell(hooks, "git switch -c x", { effect: "allow", cwd: protectedCheckout })).event.effect, "deny", "a branch move in a protected checkout is denied even where OpenCode allows it");
    assert.equal((await shell(hooks, "git reset --hard", { effect: "allow", cwd: protectedCheckout })).event.effect, "deny", "a core ask no row covers becomes a deny");
  }

  // --- guarded requests -------------------------------------------------------------------------
  {
    assert.equal((await shell(plugin({ env: {} }), "git push origin feat")).event.effect, "deny", "without the backstop variables a push is denied");
    assert.equal((await shell(plugin(), "git add . && git push origin feat")).event.effect, "deny", "a push chained after another command is denied");
    assert.equal((await shell(plugin(), "cd sub && git push origin feat", { resources: ["cd sub", "git push origin feat"] })).event.effect, "allow", "a leading cd is fine");

    const comment = "gh pr comment 1 --body hi";
    const denied = (await shell(plugin(), comment)).event;
    assert.equal(denied.effect, "deny", "gh writes without the identity variables are denied");
    assert.match(denied.message, /act as your own account/);
    assert.equal((await shell(plugin({ env: identity }), comment)).event.effect, "allow", "with the identity's full set they are allowed");
    assert.equal((await shell(plugin({ env: { ...identity, GH_TOKEN: "x" } }), comment)).event.effect, "deny", "a token left in the shell keeps them denied");

    // A command that could act as another account is not the bot's, whatever the shell variables say.
    const asBot = plugin({ env: identity });
    for (const command of [
      "GH_CONFIG_DIR=~/.config/gh gh pr comment 1 -b hi", "GH_TOKEN=abc gh pr comment 1 -b hi", "GH_HOST=x gh pr comment 1 -b hi", "HOME=/x gh pr comment 1 -b hi",
      "env -u GH_CONFIG_DIR gh pr comment 1 -b hi", "env -i gh pr comment 1 -b hi", "sudo gh pr comment 1 -b hi", "sh -c 'GH_TOKEN=abc gh pr comment 1 -b hi'",
    ]) assert.equal((await shell(asBot, command, { effect: "allow", resources: [command] })).event.effect, "deny", `${command} is denied`);
    const assigned = (await shell(asBot, "GH_CONFIG_DIR=/x; gh pr comment 1 -b hi", { resources: ["gh pr comment 1 -b hi"] })).event;
    assert.equal(assigned.effect, "deny", "an assignment OpenCode does not list counts too");
    assert.match(assigned.message, /which GitHub account/);
    for (const command of ["gh pr -R a/b comment 1 -b hi", "gh pr comment 1 --body 'GH_TOKEN is unset; rm -rf .git'", "gh pr comment 1 --body-file - <<'EOF'\nrm -rf .git\nEOF"]) {
      assert.equal((await shell(asBot, command, { resources: [command] })).event.effect, "allow", `${command} is a plain comment`);
    }
    for (const command of ['"gh" pr comment 1 -b hi', "\\gh pr comment 1 -b hi", "gh pr -R a/b comment 1 -b hi", "env -i gh pr comment 1 -b hi"]) {
      assert.equal((await shell(plugin(), command, { effect: "allow", resources: [command] })).event.effect, "deny", `${command} needs the bot identity`);
    }
    // OpenCode matches a policy on the text as written, so the plugin holds denied rows in other spellings.
    for (const command of [
      "command gh api user", '"gh" api user', "git -C . checkout main", "command roborepo git github setup",
      // Other shells, text a shell reads from its input, and more programs that run another.
      "dash -c 'gh api user'", "/bin/ksh -lc 'gh api user'", "fish --command 'gh api user'", "su me -c 'gh api user'", "sudo -Eu root dash -c 'gh api user'",
      "bash <<< 'rm -rf notes'", "sudo bash <<<'rm -rf notes'", "source /dev/stdin <<< 'rm -rf notes'", "bash <(echo 'rm -rf notes')",
      "echo 'rm -rf notes' | sh", "echo rm -rf notes | sh", "printf '%s\\n' 'ls; rm -rf notes' | sudo -n bash -s", "echo 'rm notes' | bash -o pipefail",
      "flock /tmp/l gh api user", "flock /tmp/l -c 'rm notes'", "script -q /dev/null gh api user", "gtimeout 5 gh api user",
      // Option groups, escapes, redirects and braces against a word, and commands other tools start.
      "dash -ce 'gh api user'", "bash -c -e 'gh api user'", "bash -c -- 'gh api user'", "bash -Ec 'gh api user'", "npx -c 'gh api user'",
      "printf 'ls\\ngh api user\\n' | sh", "printf 'gh %s user' api | sh", "echo -e 'ls\\ngh api user' | sh", "cat <<< 'gh api user' | sh", "eval \"$(echo 'gh api user')\"",
      "trap -- 'gh api user' EXIT", "rm>log -rf .git", "gh api>out user", "gh {api,user}",
      "roborepo run gh api user", "npm exec -- gh api user", "pnpm exec gh api user", "git submodule foreach 'gh api user'", "git rebase --exec 'gh api user' main", "git bisect run gh api user",
      "pnpm -C . exec rm -rf .git", "npm --prefix . exec rm -rf .git", "npm exec -p cowsay gh api user", "pnpm --dir . dlx gh api user", "yarn --cwd . exec gh api user",
      "watch -n1 'gh api user'", "tmux new-session -d 'gh api user'", "screen -dm gh api user",
      "corepack pnpm exec gh api user", "tmux send-keys -t s 'gh api user' Enter", "git -c core.editor='gh api user' commit",
    ]) {
      assert.equal((await shell(asBot, command, { effect: "allow", resources: [command] })).event.effect, "deny", `${command} is denied`);
    }

    {
      // Runners inside runners are read once each, not once per path to them.
      const started = Date.now();
      const { commands, unreadable } = readShellCommand(`xargs ${Array(16).fill("pnpm exec a").join(" ")} gh api user`);
      assert.ok(Date.now() - started < 1000 && !unreadable, "sixteen nested runners are read in full, quickly");
      assert.ok(commands.some((words) => words.join(" ") === "gh api user"), "and still find the command at the end");
    }
    {
      // A command too long or too nested to read in time is refused quickly, never read for minutes.
      const timed = (command) => {
        const started = Date.now();
        const { unreadable } = readShellCommand(command);
        return { unreadable, ms: Date.now() - started };
      };
      const long = `sudo ${Array(300).fill("npm exec").join(" ")} gh pr create`;
      assert.equal((await shell(asBot, long, { effect: "allow", resources: [long] })).event.effect, "deny", "the plugin refuses a command it cannot read in full");
      for (const [label, command] of [
        ["300 nested runners", long],
        ["32 nested runners", `xargs ${Array(32).fill("pnpm exec a").join(" ")} gh api user`],
        ["a wrapper's 250 KB of options", `env ${"-i ".repeat(85000)}gh api user`],
        ["250 KB of words after a runner", `npm exec ${"ab ".repeat(85000)}`],
        ["many `env` before `-S`", `${"env ".repeat(60000)}-S 'gh api user'`],
        ["a 1 MB command", `ls ${"a".repeat(1_000_000)}`],
      ]) {
        const { unreadable, ms } = timed(command);
        assert.ok(unreadable && ms < 1000, `${label}: refused in ${ms} ms`);
      }
      for (const [label, command] of [
        ["an ordinary command", "sudo -E timeout 5 bash -c 'npm exec -- gh api user'"],
        ["a 200 KB word", `ls ${"a".repeat(200_000)}`],
        ["64 KB of backticks", "`".repeat(65536)],
        // Deep enough to show the time is linear, short of the depth that overflows macOS's smaller stack.
        ["2000 nested substitutions", "$(".repeat(2000)],
        ["256 KB of `>&`", ">&".repeat(131000)],
      ]) {
        const { unreadable, ms } = timed(command);
        assert.ok(!unreadable && ms < 1000, `${label}: read in full in ${ms} ms`);
      }
      assert.deepEqual(readShellCommand("gh api>out user").commands, [["gh", "api", "user"]], "a redirect attached to a word still comes off");
    }
    {
      // Reading runs in the core's child process, under its time limit: a command that takes the reader
      // minutes is refused at the limit, and OpenCode's own process keeps running meanwhile.
      // Each `eval` has the reader read the rest again as a script, so the time multiplies with each
      // one: twenty take seconds, thirty-two take far longer than the limit.
      const slow = "eval ".repeat(32) + "gh api user";
      // Only the permission check is timed: the sidecar's minimizer, a separate process, reads it slowly too.
      const limited = plugin({ env: identity, timeLimitMs: 1500 });
      await limited["tool.execute.before"]({ tool: "shell", id: "slow", sessionID: "s1", input: { command: slow } });
      let ticks = 0;
      const ticker = setInterval(() => { ticks += 1; }, 20);
      const started = Date.now();
      const event = { sessionID: "s1", action: "shell", resources: [slow], source: { type: "tool", id: "slow" }, effect: "allow" };
      await limited["permission.evaluate"](event);
      clearInterval(ticker);
      const ms = Date.now() - started;
      assert.equal(event.effect, "deny", "a command too slow to read is refused");
      assert.ok(ms < 5000, `and refused at the limit, in ${ms} ms`);
      assert.ok(ticks >= 20, `while this process kept running (${ticks} timer ticks in ${ms} ms)`);
    }
    {
      // The plugin's own checks of a command (secret names, delete paths, what it runs) also run in a
      // child process: input that makes them slow is refused at the limit, never stalls this process.
      const limited = plugin({ env: identity, timeLimitMs: 1500 });
      const noSecrets = plugin({ env: identity, timeLimitMs: 1500, options: { deniedFiles: { read: [], edit: [] }, secretFolders: [] } });
      fs.writeFileSync(path.join(work, "a".repeat(200)), "");
      const deep = (words, parts) => Array.from({ length: words }, (_, i) => `d${i}/${Array(parts).fill("x").join("/")}`).join(" ");
      // Each either finishes in the child or is refused at its limit; a delete inside the repo may pass.
      for (const [label, hooks, command, expected] of [
        ["a glob that backtracks over a long name", limited, `ls ${"*a".repeat(40)}*b`, "deny"],
        ["a long word against the secret globs", limited, `cat ${"/.env.".repeat(20000)}`, "deny"],
        ["deep paths checked for secret names", limited, `echo ${deep(300, 300)}`, "deny"],
        ["deep delete paths", noSecrets, `rm ${deep(300, 300)}`, null],
      ]) {
        const id = `slow-${label}`;
        await hooks["tool.execute.before"]({ tool: "shell", id, sessionID: "s1", input: { command } });
        let ticks = 0;
        const ticker = setInterval(() => { ticks += 1; }, 20);
        const started = Date.now();
        const event = { sessionID: "s1", action: "shell", resources: [command], source: { type: "tool", id }, effect: "allow" };
        await hooks["permission.evaluate"](event);
        clearInterval(ticker);
        const ms = Date.now() - started;
        if (expected) assert.equal(event.effect, expected, `${label}: refused`);
        assert.ok(ms < 5000 && ticks >= ms / 100, `${label}: in ${ms} ms, while this process kept running (${ticks} timer ticks)`);
      }
      fs.rmSync(path.join(work, "a".repeat(200)));
      assert.equal((await shell(asBot, "ls notes.txt notes.txt notes.txt", { effect: "allow", resources: ["ls notes.txt notes.txt notes.txt"] })).event.effect, "allow", "a repeated word is checked and passes");
      // Following a path's links happens in the child too: a deep folder with a link to itself makes
      // each part repeat the walk, seconds of lookups.
      {
        const deepDir = path.join(work, "deep");
        fs.mkdirSync(path.join(deepDir, ...Array(200).fill("a")), { recursive: true });
        const tip = path.join(deepDir, ...Array(200).fill("a"));
        fs.symlinkSync(".", path.join(tip, "y"));
        const looping = path.join(tip, ...Array(Math.floor((4000 - tip.length) / 2)).fill("y"));
        for (const action of ["read", "edit"]) {
          const event = { sessionID: "s1", action, resources: [looping], effect: "allow" };
          let ticks = 0;
          const ticker = setInterval(() => { ticks += 1; }, 20);
          const started = Date.now();
          await limited["permission.evaluate"](event);
          clearInterval(ticker);
          const ms = Date.now() - started;
          assert.ok(ms < 5000 && ticks >= ms / 100, `a ${action} through a looping link: answered in ${ms} ms, while this process kept running (${ticks} timer ticks)`);
        }
        fs.rmSync(deepDir, { recursive: true, force: true });
      }
      // What still runs in this process is bounded by length: a path too long to name a file.
      const longRead = { sessionID: "s1", action: "read", resources: [`${"x/".repeat(5000)}f`], effect: "allow" };
      await asBot["permission.evaluate"](longRead);
      assert.equal(longRead.effect, "deny", "a read of a path longer than any file's is refused unchecked");
    }
    // The core asks before a post-merge run that shares its shell call, and OpenCode cannot ask.
    assert.equal((await shell(asBot, "roborepo delivery post-merge && echo x", { effect: "allow" })).event.effect, "deny", "a shared post-merge run is refused over its static allow");
    for (const command of ["echo 'rm -rf notes' > todo.txt", "echo 'rm notes' | grep rm", "echo data | bash build.sh", "cat <<< 'rm notes'", "git commit -m 'rm old files'", "git commit -m 'a>b {rm,x}'", "roborepo run grep rm notes.txt", "npm exec -- eslint rm", "printf 'rm\\n' > list", "bash -c 'echo $1' _ rm"]) {
      assert.equal((await shell(asBot, command, { effect: "allow", resources: [command] })).event.effect, "allow", `${command} only names a delete`);
    }

    assert.equal((await shell(plugin(), "rm notes.txt")).event.effect, "allow", "rm inside the repo is allowed");
    assert.equal((await shell(plugin(), `rm ${path.join(scratch, "x")}`)).event.effect, "allow", "rm in a temporary location is allowed");
    assert.equal((await shell(plugin(), "rm ~/scratch/x")).event.effect, "allow", "a ~/ path is expanded");
    const outsideRm = (await shell(plugin(), `rm -rf ${path.join(tmp, "elsewhere")}`)).event;
    assert.equal(outsideRm.effect, "deny", "rm outside the repo is denied");
    assert.match(outsideRm.message, /outside the current repo/);
    assert.equal((await shell(plugin(), "git rm notes.txt")).event.effect, "allow", "git rm inside the repo is allowed");
    // A path is approved only when it can be placed exactly.
    fs.symlinkSync(home, path.join(work, "link-out"));
    for (const command of [
      "rm -rf $HOME/x", 'rm -rf "$HOME/x"', "rm -rf ${HOME}", "rm -rf $(pwd)/../x", "rm -rf `pwd`", "rm -rf {/a,/b}", "rm -rf ~root/x", "rm -rf \\/etc",
      "rm -rf ../x", "rm -rf sub/../../x", "rm -rf ../*", "rm -rf */x", "rm -rf .*", "rm -rf link-out/x", "rm -rf link-out/", "rm -rf link-out/../x", "rm notes.txt > /etc/x", "rm =ls",
    ]) {
      assert.equal((await shell(plugin(), command, { resources: [command] })).event.effect, "deny", `${command} is denied`);
    }
    for (const command of ["rm -rf sub/*", "rm -f 'a b.txt' 2>/dev/null", "rm -- -odd", "rm link-out", "rm '$literal'", `rm ${path.join(work, "sub", "x")}`]) {
      assert.equal((await shell(plugin(), command, { resources: [command] })).event.effect, "allow", `${command} stays in the repo`);
    }
    // The repo's own folder and its Git data, however they are named.
    fs.symlinkSync(path.join(work, ".git"), path.join(work, "git-link"));
    for (const command of ["rm -rf .", "rm -rf ./", `rm -rf ${work}`, `rm -rf ${tmp}/../${path.basename(tmp)}/work`, "rm -rf .git", "rm -rf .GIT", "rm -f .git/index.lock", "rm -rf .git/*", "rm -rf sub/../.git", "rm -rf git-link/", "rm -rf sub/vendored/.git"]) {
      const event = (await shell(plugin(), command, { resources: [command] })).event;
      assert.equal(event.effect, "deny", `${command} is denied`);
      assert.match(event.message, /repo's own folder or its Git data/, command);
    }
    const roomy = path.join(tmp, "roomy");
    fs.mkdirSync(roomy);
    const nested = repoOn("roomy/nested", "feat");
    const inTemporary = plugin({ options: { temporaryLocations: [tmp] }, cwd: nested });
    assert.match((await shell(inTemporary, `rm -rf ${roomy}`, { resources: [`rm -rf ${roomy}`], cwd: nested })).event.message, /repo's own folder/, "a folder that holds the repo is denied, in a temporary location too");
    for (const command of [`rm -rf ${roomy}/*`, `rm -rf ${roomy}/ne*`, "rm -rf ../*"]) assert.equal((await shell(inTemporary, command, { resources: [command], cwd: nested })).event.effect, "deny", `${command} can match the repo`);
    for (const command of [
      "/bin/rm -rf .git", "FOO=1 rm -rf .git", "command rm -rf .git", "\\rm -rf .git", '"rm" -rf .git', "r''m -rf .git", "$'\\x72m' -rf .git", "RM -rf .git", "sudo -n rm -rf .git", "sudo -Eu root rm -rf .git",
      "command -p rm -rf .git", "env -i rm -rf .git", "nice rm -rf .git", "stdbuf -o L rm -rf .git", 'X="a b" rm -rf .git', ">log rm -rf .git", "{rm,-rf,.git}", "rm$IFS-rf$IFS.git", "git -C . rm -r sub", "git --no-pager rm -r sub",
      "sh -c 'rm -rf .git'", "eval rm -rf .git", "trap 'rm -rf .git' EXIT", "echo .git | xargs rm -rf", "find .git -exec rm {} +", "if true; then rm -rf .git; fi", "echo $(rm -rf .git)", `\\rm -rf ${home}/documents`,
    ]) assert.equal((await shell(plugin(), command, { resources: [command], effect: "allow" })).event.effect, "deny", `${command} is a delete too`);
    assert.equal((await shell(inTemporary, `rm -rf ${tmp}/other/.git`, { resources: [`rm -rf ${tmp}/other/.git`], cwd: nested })).event.effect, "allow", "another clone in a temporary location may go");
    assert.equal((await shell(plugin(), "rm notes.txt && env -C /other rm notes.txt", { effect: "allow" })).event.effect, "deny", "a plain delete does not cover a wrapped one with the same words");
    assert.equal((await shell(plugin(), "rm notes.txt && rm sub/x")).event.effect, "allow", "two plain deletes in the repo run");
    assert.equal((await shell(plugin(), "bash <<EOF\nrm -rf .git\nEOF", { effect: "allow", resources: ["bash"] })).event.effect, "deny", "a delete OpenCode does not list is found in the whole command");
    for (const command of ["echo rm -rf .git", "git commit -m 'rm the old file'", "grep -rn 'rm -rf' .", "npm run rm", "env CI=1 npm test", "git log --grep rm", "cat > notes.md <<'EOF'\nrm -rf .git\nEOF"]) {
      assert.equal((await shell(plugin(), command, { effect: "allow", resources: [command] })).event.effect, "allow", `${command} deletes nothing`);
    }
    for (const command of ["/bin/rm notes.txt", "rm git-link", "rm .gitignore", "rm -rf *"]) assert.equal((await shell(plugin(), command, { resources: [command] })).event.effect, "allow", `${command} is allowed`);
    const removeTool = { sessionID: "s1", action: "edit", resources: [work], effect: "allow" };
    await plugin()["permission.evaluate"](removeTool);
    assert.equal(removeTool.effect, "deny", "nor may a tool remove the repo's folder");
    for (const move of ["cd ..", "cd sub"]) {
      assert.equal((await shell(plugin(), `${move} && rm -rf x`)).event.effect, "deny", `a delete after ${move} is denied`);
    }
    const elsewhere = (await shell(plugin(), "rm only-here.txt", { cwd: sibling })).event;
    assert.equal(elsewhere.effect, "deny", "a delete run in another checkout is not in the session's repo");
    // Two sessions starting the same command at once: both folders have to pass.
    const twice = plugin();
    await twice["tool.execute.before"]({ tool: "shell", id: "twin", sessionID: "s1", input: {} });
    for (const cwd of [work, sibling]) await twice["shell.create.before"]({ command: "rm twin.txt", cwd, env: {} });
    const twin = { sessionID: "s1", action: "shell", resources: ["rm twin.txt"], source: { type: "tool", id: "twin" }, effect: "ask" };
    await twice["permission.evaluate"](twin);
    assert.equal(twin.effect, "deny", "an ambiguous folder takes the stricter answer");
    // An earlier command never counts against a later one.
    const later = plugin();
    assert.equal((await shell(later, "git add . && git push origin feat")).event.effect, "deny");
    assert.equal((await shell(later, "git push origin feat")).event.effect, "allow", "the same push run alone next is allowed");
    assert.equal((await shell(later, "git status && git push origin main", { effect: "allow" })).event.effect, "deny");
    assert.equal((await shell(later, "git status", { effect: "allow" })).event.effect, "allow", "a command that was part of a refused one runs alone");
    assert.equal((await shell(later, "rm a.txt", { cwd: sibling })).event.effect, "deny");
    assert.equal((await shell(later, "rm a.txt")).event.effect, "allow", "a delete refused in a sibling checkout is judged afresh in the repo");
    // A saved "always allow" does not lift the conditions; a person's own allow on the row does.
    assert.equal((await shell(plugin(), comment, { effect: "allow" })).event.effect, "deny", "an allowed gh write still needs the bot identity");
    assert.equal((await shell(plugin(), "rm -rf /etc/x", { effect: "allow" })).event.effect, "deny", "an allowed delete still has to stay in the repo");
    assert.equal((await shell(plugin({ options: { guardedCommands: { ...rendered.guardedCommands, github: [] } } }), comment, { effect: "allow" })).event.effect, "allow", "a row the person allows is not guarded");
    for (const command of ["gh repo fork", "gh auth logout"]) {
      assert.equal((await shell(plugin({ env: identity }), command)).event.effect, "ask", `${command} is not a post-to-github command, so its ask stands`);
    }
    assert.equal((await shell(plugin(), "rm README.md", { cwd: protectedCheckout })).event.effect, "deny", "rm in a checkout on main is denied (the core asks)");
  }

  // --- the repo's own worktree folder -----------------------------------------------------------
  {
    const folder = path.join(home, ".worktrees", "work");
    const tree = path.join(folder, "feat-x");
    fs.mkdirSync(folder, { recursive: true });
    git(work, "worktree", "add", "-q", "-b", "feat-x", tree);
    git(work, "worktree", "add", "-q", "-b", "repo-plans", path.join(folder, "store"));
    const stranger = path.join(folder, "stranger");
    git(tmp, "init", "-q", stranger);
    fs.mkdirSync(path.join(tree, ".opencode"));
    fs.symlinkSync(path.join(tree, ".opencode"), path.join(tree, "oc"));
    fs.symlinkSync(path.join(work, "notes.txt"), path.join(tree, "to-primary.txt"));
    fs.symlinkSync(tree, path.join(work, "to-tree"));
    const hooks = plugin();
    const edit = async (resource, at = hooks) => {
      const event = { sessionID: "s1", action: "edit", resources: [resource], effect: "allow" };
      await at["permission.evaluate"](event);
      return event.effect;
    };
    assert.equal((await outside(hooks, "edit", `${tree}/*`)).effect, "deny", "with no snapshot module to answer, a worktree is refused");
    seedHookSnapshot(stateRoot);
    writeSnapshot("ask");

    for (const tool of ["edit", "bash"]) assert.equal((await outside(hooks, tool, `${tree}/*`)).effect, "allow", `${tool} may write in a worktree of this repo`);
    assert.equal((await outside(hooks, "bash", tree)).effect, "allow", "and so may a request for its root, which moving the session raises");
    assert.equal((await outside(hooks, "bash", `${tree}/new/folder/*`)).effect, "allow");
    for (const file of ["a.js", "new/folder/b.js"]) assert.equal(await edit(path.join(tree, file)), "allow", `edit ${file} there`);

    for (const file of [".opencode/plugins/x.js", "oc/plugins/x.js", "opencode.json", ".git", "to-primary.txt/../.opencode/x.js"]) {
      assert.equal(await edit(path.join(tree, file)), "deny", `edit ${file} there is denied`);
    }
    assert.equal(await edit("to-tree/oc/x.js"), "deny", "also when a link in the session's own repo leads there");
    // A write through a link to a missing file creates that file.
    const missingHook = path.join(work, ".git", "hooks", "post-commit");
    assert.ok(!fs.existsSync(missingHook) && !fs.existsSync(path.join(tree, ".opencode", "plugins")));
    for (const [name, target] of [["d1", ".opencode/plug.js"], ["d2", "opencode.json"], ["d3", ".opencode/plugins"], ["d4", missingHook], ["d5", "d1"], ["d6", "./oc/../opencode.json"], ["d7", "d7"], ["d8", "later.js"]]) fs.symlinkSync(target, path.join(tree, name));
    for (const file of ["d1", "d2", "d3/x.js", "d4", "d5"]) assert.equal(await edit(path.join(tree, file)), "deny", `edit through ${file}, a link to a missing guarded file, is denied`);
    assert.equal(await edit(path.join(tree, "d6")), "deny", "a link's own text is walked as the system walks it");
    assert.equal(await edit("to-tree/d1"), "deny");
    assert.equal(await edit(path.join(tree, "d8")), "allow", "a link to a missing ordinary file is an ordinary write");
    fs.mkdirSync(path.join(tree, "sub", "dir"), { recursive: true });
    fs.symlinkSync("sub/dir", path.join(tree, "lk"));
    assert.equal(await edit(`${tree}/lk/../oc/x.js`), "deny", "`..` applied before links are followed names a guarded file");
    // A link's own `..` applies after the link before it, also when the tidied path names a file.
    fs.mkdirSync(path.join(tree, ".opencode", "dir"), { recursive: true });
    for (const name of ["plain.txt", "config"]) fs.writeFileSync(path.join(tree, name), "x");
    for (const [link, alias, to, file] of [["s1", "a1", ".opencode/dir", "plain.txt"], ["s2", "a2", path.join(work, ".git", "hooks"), "config"]]) {
      fs.symlinkSync(to, path.join(tree, link));
      fs.symlinkSync(`${link}/../${file}`, path.join(tree, alias));
      assert.equal(await edit(path.join(tree, alias)), "deny", `${alias} lands beside ${to}, not on ${file}`);
    }
    assert.equal(await edit(path.join(tree, "plain.txt")), "allow");
    for (let n = 1; n <= 39; n += 1) fs.symlinkSync(n === 1 ? ".opencode/plug.js" : `c${n - 1}`, path.join(tree, `c${n}`));
    for (const n of [17, 31, 39]) assert.equal(await edit(path.join(tree, `c${n}`)), "deny", `a chain of ${n} links to a missing guarded file is denied`);
    await edit(path.join(tree, "d7")); // a link to itself must not hang
    assert.equal(await edit(tree), "deny", "the worktree's own folder is not a file to edit");

    for (const [name, dir] of [["the plan store", path.join(folder, "store")], ["another repo in the folder", stranger], ["the folder itself", folder], ["a worktree elsewhere", sibling]]) {
      assert.equal((await outside(hooks, "edit", `${dir}/*`)).effect, "deny", `${name} stays closed`);
    }
    const inTree = plugin({ cwd: tree });
    assert.equal((await outside(inTree, "edit", `${work}/*`)).effect, "deny", "a session in a worktree may not write in the primary checkout");
    assert.equal(await edit("to-primary.txt", inTree), "deny", "nor through a link");
    assert.equal((await shell(hooks, `rm ${tree}/a.js`)).event.effect, "deny", "a shell delete stays inside the session's own checkout");
  }

  // --- outside the repo -------------------------------------------------------------------------
  {
    const hooks = plugin();
    assert.equal((await outside(hooks, "read", `${sibling}/*`)).effect, "allow", "a read of a sibling worktree is allowed");
    assert.equal((await outside(hooks, "edit", `${sibling}/*`)).effect, "deny", "an edit of a sibling worktree is denied");
    assert.equal((await outside(hooks, "bash", `${sibling}/*`)).effect, "deny", "any other tool counts as a write");
    assert.equal((await outside(hooks, "read", `${path.join(tmp, "elsewhere")}/*`)).effect, "deny", "a read outside the repo family is denied");
    assert.equal((await outside(hooks, "edit", `${scratch}/*`)).effect, "allow", "a temporary location is allowed");
    assert.equal((await outside(hooks, "shell", "*")).effect, "deny", "a command OpenCode could not analyze is denied");
    writeSnapshot("allow");
    const open = plugin({ boundary: "allow" });
    assert.equal((await outside(open, "shell", "*")).effect, "allow", "with the boundary off it is allowed");
    assert.equal((await outside(open, "edit", `${path.join(tmp, "elsewhere")}/*`)).effect, "allow", "with the boundary off outside writes are allowed");
    writeSnapshot("ask");
    assert.equal((await outside(plugin({ boundary: "allow" }), "edit", `${path.join(tmp, "elsewhere")}/*`)).effect, "deny", "where the plugin and the core disagree, the stricter answer wins");
    const unknown = { sessionID: "s1", action: "external_directory", resources: [`${sibling}/*`], source: { type: "tool", id: "never-seen" }, effect: "ask" };
    await hooks["permission.evaluate"](unknown);
    assert.equal(unknown.effect, "deny", "a call the plugin never saw counts as a write");

    const planted = { sessionID: "s1", action: "edit", resources: [path.join(work, ".opencode", "plugins", "x.js")], effect: "allow" };
    await hooks["permission.evaluate"](planted);
    assert.equal(planted.effect, "deny", "planting OpenCode project config is denied");
    fs.symlinkSync(path.join(work, ".git"), path.join(work, "g"));
    fs.mkdirSync(path.join(work, ".opencode"), { recursive: true });
    fs.symlinkSync(path.join(work, ".opencode"), path.join(work, "oc"));
    fs.mkdirSync(path.join(home, ".ssh"), { recursive: true });
    fs.writeFileSync(path.join(home, ".ssh", "key"), "PRIVATE");
    // No file is named .env: an agent's sandbox may refuse to create or delete one.
    fs.symlinkSync(path.join(home, ".ssh", "key"), path.join(work, "settings.txt"));
    const file = async (action, resource, effect) => {
      const event = { sessionID: "s1", action, resources: [resource], effect };
      await hooks["permission.evaluate"](event);
      return event.effect;
    };
    for (const target of [".GIT/config", ".git/hooks/pre-push", "g/config", "oc/x.js", "opencode.json", "OpenCode.JSONC"]) assert.equal(await file("edit", target, "allow"), "deny", `edit ${target} is denied`);
    for (const target of [".env", "settings.txt", "sub/id_rsa", "server.pem", path.join(work, ".env")]) assert.equal(await file("read", target, "allow"), "deny", `read ${target} is denied`);
    assert.equal(await file("edit", "src.js", "ask"), "ask", "a person's ask on edits stands inside the repo");
    assert.equal(await file("read", ".env.example", "ask"), "ask", "and so does OpenCode's own ask");
    const ordinary = { sessionID: "s1", action: "edit", resources: [path.join(work, "src.js")], effect: "allow" };
    await hooks["permission.evaluate"](ordinary);
    assert.equal(ordinary.effect, "allow", "an ordinary edit in the repo is allowed");
  }

  // --- a core that cannot answer denies -----------------------------------------------------------
  {
    const broken = (name, body) => {
      const dir = path.join(tmp, name);
      fs.cpSync(safeguards, dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "push-guard.mjs"), body);
      return dir;
    };
    const crash = broken("crash", "export function decideShellRequest() { process.exit(3) }\nexport function environmentShellsActAsBot() { return false }\n");
    assert.equal((await shell(plugin({ coreDir: crash }), "git status", { effect: "allow" })).event.effect, "deny", "a crashing core denies");
    const hang = broken("hang", "export function decideShellRequest() { for (;;) {} }\nexport function environmentShellsActAsBot() { return false }\n");
    assert.equal((await shell(plugin({ coreDir: hang, timeLimitMs: 300 }), "git status", { effect: "allow" })).event.effect, "deny", "a hung core denies");
    const silent = broken("silent", "export function decideShellRequest() { return { decision: 'maybe' } }\nexport function environmentShellsActAsBot() { return false }\n");
    assert.equal((await shell(plugin({ coreDir: silent }), "git status", { effect: "allow" })).event.effect, "deny", "a core with no readable decision denies");
    const noBridge = createRoborepoPlugin({ options: { env: backstop }, bridgeDecision: null, coreDir: "/missing", gitHooksDir, hooksFile, home }).hooks;
    assert.equal((await shell(noBridge, "git status", { effect: "allow" })).event.effect, "deny", "a safeguards folder that cannot load denies");
    // OpenCode's own executable is not Node: the core runs in the Node the plugin found on PATH.
    const noNode = createRoborepoPlugin({ options: { env: backstop }, bridgeDecision, nodePath: null, coreDir: safeguards, gitHooksDir, hooksFile, home }).hooks;
    const noNodeAnswer = (await shell(noNode, "git status", { effect: "allow" })).event;
    assert.equal(noNodeAnswer.effect, "deny", "with no node on PATH every checked call is denied");
    assert.match(noNodeAnswer.message, /no `node` on the PATH/);
    const notNode = createRoborepoPlugin({ options: { env: backstop }, bridgeDecision, nodePath: "/bin/echo", coreDir: safeguards, gitHooksDir, hooksFile, home }).hooks;
    assert.equal((await shell(notNode, "git status", { effect: "allow" })).event.effect, "deny", "a runtime that is not Node gives no decision, which denies");
    assert.equal(findNode({ PATH: path.dirname(process.execPath) }), process.execPath, "findNode finds node on PATH");
    assert.equal(findNode({ PATH: tmp }), null, "and reports none when PATH has none");
  }

  // --- repo instructions, titles, telemetry --------------------------------------------------------
  {
    fs.writeFileSync(path.join(work, "AGENTS.md"), "root rules");
    fs.mkdirSync(path.join(work, "sub"), { recursive: true });
    fs.writeFileSync(path.join(work, "sub", "CLAUDE.md"), "sub rules");
    fs.writeFileSync(path.join(work, "CLAUDE.md"), "ignored: AGENTS.md wins in its folder");
    assert.deepEqual(repoInstructionFiles(path.join(work, "sub")).map((f) => f.relative), ["AGENTS.md", path.join("sub", "CLAUDE.md")], "AGENTS.md, else CLAUDE.md, repo root first");

    const linked = path.join(tmp, "linked-instructions");
    git(tmp, "init", "-q", linked);
    fs.symlinkSync(path.join(home, ".ssh", "key"), path.join(linked, "AGENTS.md"));
    assert.deepEqual(repoInstructionFiles(linked), [], "an instruction file that links out of the repo is not read");

    const title = `node "${path.join(repoRoot, "scripts/cli/main.mjs")}" plans session-title --harness opencode`;
    writeSidecar({
      SessionStart: [{ matcher: "startup|resume", hooks: [{ type: "command", command: recorder }] }],
      UserPromptSubmit: [{ matcher: "", hooks: [{ type: "command", command: title }, { type: "command", command: recorder }] }],
      PreToolUse: [{ matcher: "", hooks: [{ type: "command", command: recorder }] }],
      PostToolUse: [{ matcher: "", hooks: [{ type: "command", command: recorder }] }],
      Stop: [{ hooks: [{ type: "command", command: recorder }] }],
    });
    putCalls = [];
    titleUpdates = [];
    const hooks = plugin({ cwd: path.join(work, "sub") });
    await hooks["session.prompt"]({ sessionID: "s2", prompt: { text: "/plan-execute go\nSession title: /plan-execute: Ship the thing" } });
    assert.deepEqual(putCalls.map((c) => c.value.split("\n")[0]), ["Instructions from AGENTS.md in this repo:", `Instructions from ${path.join("sub", "CLAUDE.md")} in this repo:`], "repo instructions are added, nearest folder last");
    assert.ok(putCalls.every((c) => c.sessionID === "s2" && /^[a-z0-9][a-z0-9._-]*$/.test(c.key)), "keyed per file for this session, in the key format OpenCode accepts");
    assert.deepEqual(putCalls.map((c) => c.key), ["roborepo-agents.md", "roborepo-sub-claude.md"]);
    assert.deepEqual(titleUpdates, [{ sessionID: "s2", title: "/plan-execute: Ship the thing" }], "the plan-suite title hook sets the stage title");
    sessionTitle = "/plan-execute: Ship the thing";
    await hooks["session.prompt"]({ sessionID: "s2", prompt: { text: "keep going" } });
    sessionTitle = undefined;
    assert.equal(putCalls.length, 2, "instructions are added once per session");
    await hooks["tool.execute.before"]({ tool: "shell", id: "t1", sessionID: "s2", input: { command: "ls" } });
    await hooks["tool.execute.after"]({ tool: "shell", id: "t1", sessionID: "s2", input: { command: "ls" } });
    await hooks["session.experimental.idle"]({ sessionID: "s2" });
    await hooks["session.experimental.idle"]({ sessionID: "s2", background: true });
    fs.writeFileSync(path.join(tmp, "opencode.json"), JSON.stringify({ mcp: { servers: { docs: {}, "docs.api": {} } } }));
    await hooks["tool.execute.before"]({ tool: "edit", id: "t2", sessionID: "s2", input: { path: "a.js" } });
    await hooks["tool.execute.before"]({ tool: "docs_api_find_page", id: "t3", sessionID: "s2", input: {} });
    const events = fs.readFileSync(recorded, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    assert.deepEqual(events.map((e) => e.hook_event_name), ["SessionStart", "UserPromptSubmit", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop", "PreToolUse", "PreToolUse"], "one SessionStart on the first prompt, tool events around the call, Stop on idle");
    // A Stop hook's text continues the turn, and the hook hears what state the turn ended in.
    const stopInputs = [];
    const note = "Pull request 7 needs a follow-up";
    const speaking = async (command, text) => {
      stopInputs.push(JSON.parse(text));
      return JSON.stringify({ hookSpecificOutput: { hookEventName: "Stop", additionalContext: note } });
    };
    writeSidecar({ Stop: [{ hooks: [{ type: "command", command: "note" }] }] });
    const state = ({ background_tasks, agent_id }) => [background_tasks, agent_id];
    const ending = plugin({ cwd: home, runHook: speaking });
    putCalls = [];
    removed = [];
    await ending["session.prompt"]({ sessionID: "s3", prompt: { text: "hello" } });
    await ending["session.prompt"]({ sessionID: "s3", prompt: { text: "again" } });
    assert.deepEqual(removed, [{ sessionID: "s3", key: "roborepo-note" }], "an earlier release's note is removed once, and a failure does not stop the prompt");
    assert.deepEqual([continued, putCalls], [[], []], "nothing reaches the agent with the message");
    await ending["session.experimental.idle"]({ sessionID: "s3", background: [] });
    assert.deepEqual(continued, [{ sessionID: "s3", text: note }], "the text is sent once the turn ends");
    await ending["session.experimental.idle"]({ sessionID: "s3", background: ["npm test"] });
    assert.deepEqual(stopInputs.map(state), [[[], undefined], [["npm test"], undefined]],
      "running shells are reported");
    await plugin({ cwd: home, runHook: speaking, parentID: "s3" })["session.experimental.idle"]({ sessionID: "s4", background: [] });
    assert.equal(stopInputs.at(-1).agent_id, "s4", "a child session's turn is a subagent's");
    // A follow-up that cannot be sent never fails the turn, and the log says it was lost.
    const refuses = async () => { throw new Error("session is gone"); };
    for (const [continueSession, reason] of [[null, "this OpenCode release has no call for it"], [refuses, "session is gone"]]) {
      const logged = [];
      const hooks = plugin({ cwd: home, runHook: speaking, continueSession, log: (line) => logged.push(line) });
      logged.length = 0; // starting the plugin can log what this system cannot do
      await hooks["session.experimental.idle"]({ sessionID: "s5", background: [] });
      assert.deepEqual(logged, [`roborepo: could not hand the agent its follow-up (${reason})`], "an unsent follow-up is logged");
    }
    if (process.platform !== "win32") {
      // An instruction file swapped for a pipe would block a read until something writes to it, and a
      // huge one takes long to read: both are read in the child, and left out.
      const odd = path.join(tmp, "odd-instructions");
      fs.mkdirSync(path.join(odd, ".git"), { recursive: true });
      fs.mkdirSync(path.join(odd, "sub"));
      spawnSync("mkfifo", [path.join(odd, "AGENTS.md")]);
      fs.writeFileSync(path.join(odd, "sub", "AGENTS.md"), "x".repeat(2 * 1024 * 1024));
      putCalls = [];
      let ticks = 0;
      const ticker = setInterval(() => { ticks += 1; }, 20);
      const started = Date.now();
      await plugin({ cwd: path.join(odd, "sub"), timeLimitMs: 1500 })["session.prompt"]({ sessionID: "s-odd", prompt: { text: "hi" } });
      clearInterval(ticker);
      const ms = Date.now() - started;
      assert.ok(ms < 5000 && ticks >= ms / 100, `a pipe and a huge file as instructions: answered in ${ms} ms, while this process kept running (${ticks} timer ticks)`);
      assert.equal(putCalls.length, 0, "neither is added to the session");
      // A link to a secret file inside the repo is the repo's, but its text must not reach the model.
      const leaky = path.join(tmp, "leaky-instructions");
      fs.mkdirSync(path.join(leaky, ".git"), { recursive: true });
      // `.aws/credentials`, not `.env`: a sandbox that guards `.env` files would keep this run from removing it.
      fs.mkdirSync(path.join(leaky, ".aws"));
      fs.writeFileSync(path.join(leaky, ".aws", "credentials"), "TOKEN=walrus\n");
      fs.symlinkSync(path.join(".aws", "credentials"), path.join(leaky, "AGENTS.md"));
      putCalls = [];
      await plugin({ cwd: leaky })["session.prompt"]({ sessionID: "s-leaky", prompt: { text: "hi" } });
      assert.ok(!putCalls.some((c) => c.value.includes("walrus")), "an instruction file that links to a secret file is not added");
      // A hard link is the secret file itself under another name.
      fs.rmSync(path.join(leaky, "AGENTS.md"));
      fs.linkSync(path.join(leaky, ".aws", "credentials"), path.join(leaky, "AGENTS.md"));
      putCalls = [];
      await plugin({ cwd: leaky })["session.prompt"]({ sessionID: "s-hard", prompt: { text: "hi" } });
      assert.ok(!putCalls.some((c) => c.value.includes("walrus")), "an instruction file hard linked to a secret file is not added");
    }
    {
      // A child that gives no answer denies a read and a search, and withholds a search's result.
      const failing = createRoborepoPlugin({
        options: { ...rendered, env: backstop }, bridgeDecision, runScript: async () => ({ error: "the stub failed" }), coreDir: safeguards, gitHooksDir, hooksFile, home,
        getSession: async () => ({ location: { directory: work } }),
      }).hooks;
      const read = { sessionID: "s1", action: "read", resources: ["notes.txt"], effect: "allow" };
      await failing["permission.evaluate"](read);
      assert.equal(read.effect, "deny", "a read whose path cannot be resolved is refused");
      const search = { sessionID: "s1", action: "grep", resources: ["*"], metadata: { path: "notes" }, effect: "allow" };
      await failing["permission.evaluate"](search);
      assert.equal(search.effect, "deny", "a search whose folder cannot be resolved is refused");
      const result = { tool: "grep", sessionID: "s1", status: "completed", result: { output: [{ entry: { path: "notes.txt" } }], content: "notes.txt:1:x" } };
      await failing["tool.execute.after"](result);
      assert.deepEqual(result.result.output, [], "a search result whose paths cannot be resolved is withheld");
    }
    assert.equal(events[3].tool_name, "Bash", "hooks get Claude's tool names");
    assert.deepEqual([events[6].tool_name, events[6].tool_input.file_path], ["Edit", "a.js"], "and its file key");
    assert.equal(events[7].tool_name, "mcp__docs_api__find_page", "and its MCP names, by the longest server name that fits");
    assert.equal(events[3].session_id, "s2");
    assert.equal(events[3].cwd, path.join(work, "sub"));
  }

  // --- the module OpenCode loads registers each hook and records the instructions API --------------
  {
    const registered = [];
    const domain = (name) => ({ hook: (event, handler) => registered.push([`${name}.${event}`, typeof handler]) });
    const statusFile = path.join(repoRoot, "globals/harnesses/opencode/status.json");
    const ctx = { options: {}, tool: domain("tool"), shell: domain("shell"), permission: domain("permission"), session: { ...domain("session"), get: async () => ({}), update: async () => {}, instructions: { entry: { put: async () => {} } } } };
    try {
      await pluginEntry.setup(ctx);
      assert.deepEqual(registered.map(([name]) => name).sort(), ["permission.evaluate", "session.experimental.idle", "session.prompt", "shell.create.before", "tool.execute.after", "tool.execute.before"], "every hook registers under OpenCode's domain and name");
      const status = JSON.parse(fs.readFileSync(statusFile, "utf8"));
      assert.equal(status.instructionsApi, true, "setup records that the instructions API exists");
      assert.ok(status.hooks.includes("permission.evaluate") && status.node, "and the hooks and Node the safeguards need");
    } finally {
      fs.rmSync(statusFile, { force: true });
    }
  }

  console.log("opencode plugin: follows the core, allows guarded requests only by their conditions, fails closed, and runs repo instructions, titles, telemetry, and the minimizer");
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
