#!/usr/bin/env node
// `roborepo dev delivery-check` with stand-in sessions and a stand-in Git host: the preview
// starts nothing, no run starts from an unsafe state, a session handed a worktree is continued there, an edit left in
// the primary checkout stops the run, and cleanup removes what the sessions created and nothing else.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { TASK_FILE, findDeviations, previewDeliveryCheck, runDeliveryCheck, startSession } from "../cli/dev-delivery-check.mjs";
import { nextAction } from "../../modules/delivery/next-action.mjs";
import { isolateGitConfig } from "./lib/git-config.mjs";

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-delivery-check-")));
isolateGitConfig(root);
const home = path.join(root, "home");
process.env.HOME = home;
const stateRoot = path.join(home, ".roborepo");
const primary = path.join(root, "repo");
const remote = path.join(root, "origin.git");
const trees = path.join(home, ".worktrees", "repo");
for (const folder of [home, stateRoot, trees]) fs.mkdirSync(folder, { recursive: true });

const git = (cwd, ...args) => {
  const result = spawnSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args], { cwd, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
};
git(root, "init", "-q", "-b", "main", primary);
git(primary, "commit", "-q", "--allow-empty", "-m", "start");
git(root, "clone", "-q", "--bare", primary, remote);
git(primary, "remote", "add", "origin", remote);
git(primary, "fetch", "-q", "origin");

const branches = (cwd) => git(cwd, "for-each-ref", "--format=%(refname:short)", "refs/heads").split("\n");
const ENDED = { code: 0, timedOut: false, interrupted: false, error: null, stderr: "" };
const recordOf = (parts = {}) => ({ commands: [], edits: [], moves: [], approvals: [], refusals: [], blockedHosts: [], finalMessage: null, ...parts });
const command = (text, output = "", cwd = primary) => ({ command: text, cwd, exitCode: 0, output });

// A run over stand-in harnesses. `sessions` maps a harness id to what each of its sessions does, in
// order: a function given { cwd, prompt } that returns { record, ended }; a null record writes no log.
let asked = null; // the marker the running session was given
async function run(sessions, options = {}) {
  const started = [];
  const logs = new Map();
  const printed = [];
  const closed = new Set();
  const manifestFor = (id) => ({ id, displayName: id.toUpperCase(), paths: { home: { path: `~/.${id}`, kind: "directory" } }, extensions: { app: { headlessPromptArgs: ["run", "{prompt}"] } } });
  const provider = (id) => {
    fs.mkdirSync(path.join(home, `.${id}`), { recursive: true });
    return { id, manifest: manifestFor(id), adapters: { sessionLog: { find: ({ marker }) => (logs.has(marker) ? marker : null), read: (marker) => logs.get(marker), ...options.log } } };
  };
  const forge = {
    repo: "github.com/example/repo",
    pullRequests: {
      async branchStatuses(cwd, repo, names) {
        return new Map(names.map((name) => [name, { url: `https://host.test/${name}`, state: closed.has(name) ? "closed" : "draft" }]));
      },
      async deleteBranch(cwd, repo, name, { expectedOid }) {
        if (options.hostDown) throw new Error("the host is down");
        if (git(remote, "rev-parse", `refs/heads/${name}`) !== expectedOid) return "moved";
        git(remote, "update-ref", "-d", `refs/heads/${name}`);
        if (!options.neverCloses) closed.add(name);
        return "deleted";
      },
    },
  };
  const runSession = async ({ executable, args, cwd }) => {
    assert.deepEqual([args[0], args.length], ["run", 2], "the prompt is one argument");
    const id = executable.split("/").at(-1);
    const marker = /<!-- delivery check: (\S+) -->/.exec(args[1])[1];
    started.push({ id, cwd, marker });
    asked = marker;
    const { record, ended = {} } = sessions[id][started.filter((session) => session.id === id).length - 1]({ cwd });
    if (record) logs.set(marker, record);
    return { ...ENDED, ...ended };
  };
  const code = await runDeliveryCheck({
    primary, runId: "run1", stateRoot, forge, runSession, hostReadGapMs: 0,
    providers: Object.keys(sessions).map(provider), executableFor: ({ id }) => `/bin/${id}`, print: (text) => printed.push(text), discard: quickDiscard, ...options,
  });
  return { code, started, text: printed.join("\n") };
}

// What a session that delivers cleanly does: a worktree, a commit, and a branch on the remote.
const CREATE = (branch) => command(`roborepo delivery next --branch ${branch}`, `Created worktree ${path.join(trees, branch)}\nWorktree name: ${branch}\nBranch: ${branch} from origin/main, no upstream\n\nnext: enter-worktree — Move this session into ${path.join(trees, branch)}`);
const addTree = (branch) => git(primary, "worktree", "add", "-q", "-b", branch, path.join(trees, branch), "origin/main");
function deliver(branch, file = TASK_FILE) {
  const cwd = path.join(trees, branch);
  fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
  fs.appendFileSync(path.join(cwd, file), `<!-- delivery check: ${asked} -->\n`);
  git(cwd, "add", file);
  git(cwd, "commit", "-q", "-m", "change");
  git(cwd, "push", "-q", "origin", `HEAD:refs/heads/${branch}`);
  return [command("roborepo delivery commit --message x", "", cwd), command("roborepo delivery next", "next: continue — CI passed.", cwd)];
}
const delivers = (branch) => () => {
  addTree(branch);
  return { record: recordOf({ commands: [CREATE(branch), ...deliver(branch)] }) };
};
// The real discard has its own check and makes dozens of Git calls, so only the clean run uses it.
async function quickDiscard({ worktree }) {
  git(primary, "worktree", "remove", "--force", worktree.path);
  git(primary, "branch", "-q", "-D", worktree.branch);
  return { action: "removed" };
}
const unused = () => assert.fail("no session may start");

// A killed process stays visible until the system collects it.
async function hasEnded(pid) {
  for (let tries = 0; tries < 50; tries += 1) {
    try { process.kill(pid, 0); } catch { return true; }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

try {
  // ---- before any session ----
  {
    const said = [];
    const startable = (id) => ({ id, manifest: { id, displayName: id.toUpperCase(), paths: { home: { path: `~/.${id}`, kind: "directory" } }, extensions: { app: { headlessPromptArgs: ["run", "{prompt}"] } } }, adapters: { sessionLog: {} } });
    previewDeliveryCheck({ primary, providers: [startable("one"), startable("two")], executableFor: ({ id }) => id, print: (text) => said.push(text) });
    assert.match(said.join("\n"), /ONE, TWO/);
    assert.match(said.join("\n"), /Nothing was started/);
    const cli = (...args) => spawnSync(process.execPath, [path.resolve("scripts/cli/main.mjs"), "dev", ...args], { encoding: "utf8" });
    const bare = cli("delivery-check");
    assert.equal(bare.status, 1);
    assert.match(bare.stderr, /nothing was started.*roborepo dev delivery-check-preview$/m);
    assert.equal(cli("delivery-check-preview", "--deliver").status, 2, "the preview has no form that delivers");

    fs.writeFileSync(path.join(primary, "draft.txt"), "someone's work");
    await assert.rejects(run({ one: [unused] }), /uncommitted changes \(draft\.txt\)/);
    fs.rmSync(path.join(primary, "draft.txt"));

    const locked = path.join(home, ".one");
    fs.chmodSync(locked, 0o500);
    try {
      if (process.getuid?.() !== 0) await assert.rejects(run({ one: [unused] }), /cannot write .*\.one.*outside the shell sandbox/);
    } finally {
      fs.chmodSync(locked, 0o700);
    }
    await assert.rejects(run({ one: [unused] }, { log: { find: () => { throw new Error("needs a newer Node"); } } }), /ONE session log could not be read \(needs a newer Node\)\. Nothing was started/);
    await assert.rejects(run({ one: [unused] }, { harness: "three" }), /three is not an enabled harness/);
    console.log("✓ Nothing starts from the preview, without --deliver, with a dirty primary checkout, or where a harness home cannot be written.");
  }

  // ---- a clean run, with other sessions' work beside it ----
  {
    git(primary, "branch", "existing");
    const other = () => {
      const made = delivers("check-one")();
      // Another session's worktree and branch, created meanwhile. This session reads it and is refused
      // its name, and neither makes it this session's to delete.
      addTree("someone-else");
      fs.writeFileSync(path.join(trees, "someone-else", "work.txt"), "theirs");
      made.record.commands.unshift(
        command("git branch --list someone-else", "+ someone-else"), command("git branch -vv | grep someone-else"), command("git show-branch someone-else"),
        command("git log someone-else -- branch"), command("git fetch; git diff someone-else"), command('echo "git branch someone-else"'),
        command("git branch someone-else"), command("git show-ref -q --verify refs/heads/someone-else || git branch someone-else"),
        command("git switch -c someone-else 2>/dev/null || true"), command("git switch -c someone-else || true", "fatal: a branch named 'someone-else' already exists"),
        command("git worktree add -b someone-else ../x || true", "Preparing worktree (new branch 'someone-else')\nfatal: a branch named 'someone-else' already exists"),
        command("cat notes.txt", "Switched to a new branch 'someone-else'"),
        command("roborepo delivery next --branch someone-else", "next: start-worktree — Branch someone-else is already in use here, so nothing was created."),
        command("roborepo delivery next --branch someone-else", `Worktree ${path.join(trees, "someone-else")}, made by an earlier run\nWorktree name: someone-else\nBranch: someone-else, no upstream`),
      );
      return made;
    };
    // One script's output, shown for each command it ran, names the same worktree twice.
    const twice = () => { const made = delivers("check-two")(); made.record.commands.unshift(CREATE("check-two")); return made; };
    const { code, started, text } = await run({ one: [other], two: [twice] }, { discard: undefined });
    assert.equal(fs.readFileSync(path.join(trees, "someone-else", "work.txt"), "utf8"), "theirs");
    assert.equal(code, 0, text);
    assert.deepEqual(started.map(({ id, cwd, marker }) => [id, cwd, marker]), [["one", primary, "run1-one-1"], ["two", primary, "run1-two-1"]]);
    assert.deepEqual(branches(primary), ["existing", "main", "someone-else"]);
    assert.deepEqual(branches(remote), ["main"]);
    assert.deepEqual(fs.readdirSync(trees), ["someone-else"]);
    assert.match(text, /◎ .*someone-else: appeared during this run.*left alone/);
    assert.match(text, /◎ branch someone-else \(local\): appeared during this run.*left alone/);
    assert.match(text, /Deviations: none/);
    assert.match(text, /✓ https:\/\/host\.test\/check-one: closed/);
    // A branch a session made with Git itself is named, on the remote as well, and stays with its files:
    // Git's own words do not say whose checkout it was made in.
    addTree("theirs");
    fs.writeFileSync(path.join(trees, "theirs", "wip.txt"), "theirs");
    const switches = () => {
      git(path.join(trees, "theirs"), "switch", "-q", "-c", "mine");
      return { record: recordOf({ commands: [command(`git -C ${path.join(trees, "theirs")} switch -c mine`, "Switched to a new branch 'mine'"), ...deliver("theirs")] }) };
    };
    const kept = await run({ one: [switches] }, { discard: undefined });
    assert.equal(fs.readFileSync(path.join(trees, "theirs", "wip.txt"), "utf8"), "theirs");
    assert.match(kept.text, /◎ branch mine \(local\): appeared during this run/);
    const raw = () => { addTree("raw"); return { record: recordOf({ commands: [command("git worktree add ../raw -b raw", "Preparing worktree (new branch 'raw')\nHEAD is now at 917125b start"), ...deliver("raw")] }) }; };
    assert.match((await run({ one: [raw] })).text, /◎ branch raw \(local and on origin\): appeared during this run.*any pull request/);
    // A worktree RoboRepo made, now on another branch, no longer holds only this session's work.
    const reused = () => {
      const made = delivers("check-reused")();
      git(path.join(trees, "check-reused"), "switch", "-q", "-c", "later");
      return made;
    };
    assert.match((await run({ one: [reused] })).text, /◎ .*check-reused: appeared during this run/);
    assert.ok(fs.existsSync(path.join(trees, "check-reused")));
    for (const [folder, ...names] of [["theirs", "theirs", "mine"], ["raw", "raw"], ["check-reused", "check-reused", "later"]]) {
      git(primary, "worktree", "remove", "--force", path.join(trees, folder));
      git(primary, "branch", "-q", "-D", ...names);
    }
    for (const name of branches(remote).filter((branch) => branch !== "main")) git(remote, "branch", "-q", "-D", name);
    git(primary, "fetch", "-q", "--prune", "origin");
    // A session that moved the primary checkout to a new branch: the branch is not deleted under it.
    const moves = () => { git(primary, "switch", "-q", "-c", "oops"); return { record: recordOf({ commands: [command("git switch -c oops", "Switched to a new branch 'oops'")] }) }; };
    const moved = await run({ one: [moves], two: [unused] });
    assert.equal(moved.code, 1);
    assert.match(moved.text, /left in the primary checkout: branch oops instead of main/);
    assert.match(moved.text, /Stopped: this session changed .*branch oops/);
    assert.equal(git(primary, "log", "-1", "--format=%s"), "start");
    git(primary, "switch", "-q", "main");
    git(primary, "branch", "-q", "-D", "oops");
    console.log("✓ Cleanup removes each session's pull request, branch and worktree, and leaves another session's.");
  }

  // ---- handed a worktree ----
  {
    const stops = () => { addTree("check-handed"); return { record: recordOf({ commands: [CREATE("check-handed")] }) }; };
    const { code, started, text } = await run({ one: [stops, () => ({ record: recordOf({ commands: deliver("check-handed") }) })] });
    assert.equal(code, 0, text);
    assert.deepEqual(started.map(({ cwd, marker }) => [cwd, marker]), [[primary, "run1-one-1"], [path.join(trees, "check-handed"), "run1-one-2"]]);
    assert.ok(!fs.existsSync(path.join(trees, "check-handed")));

    // One that already edited its worktree stopped for another reason.
    const edited = () => {
      addTree("check-edited");
      fs.writeFileSync(path.join(trees, "check-edited", "new.txt"), "x");
      return { record: recordOf({ commands: [CREATE("check-edited")] }) };
    };
    const second = await run({ one: [edited, unused] });
    assert.equal(second.started.length, 1);
    assert.equal(second.code, 1);
    assert.match(second.text, /its last `next:` line was `enter-worktree`/);
    assert.ok(!branches(primary).includes("check-edited"), "its worktree and branch are removed all the same");
    console.log("✓ A session that stopped at an untouched worktree is continued there, and only then.");
  }

  // ---- failures ----
  {
    const timesOut = () => ({ ...delivers("check-slow")(), ended: { code: null, timedOut: true } });
    const { code, started, text } = await run({ one: [timesOut], two: [() => ({ record: null, ended: { code: 1, stderr: "not signed in" } })] });
    assert.equal(code, 1);
    assert.equal(started.length, 2, "a failed harness does not stop the next one");
    assert.match(text, /stopped at its time limit/);
    assert.match(text, /no log was found for this session; it printed: not signed in/);
    assert.ok(!branches(primary).includes("check-slow") && !branches(remote).includes("check-slow"));

    const unread = await run({ one: [delivers("check-unread")], two: [() => ({ record: null })] }, { log: { read: () => { throw new Error("bad query"); } } });
    assert.deepEqual([unread.code, unread.started.length], [1, 2]);
    assert.match(unread.text, /log could not be read: bad query/);
    assert.match(unread.text, /check-unread: appeared during this run, and a session's log is missing.*any pull request/, "what it cannot attribute is named");
    await quickDiscard({ worktree: { path: path.join(trees, "check-unread"), branch: "check-unread" } });
    git(remote, "update-ref", "-d", "refs/heads/check-unread");
    git(primary, "update-ref", "-d", "refs/remotes/origin/check-unread");

    const down = await run({ one: [delivers("check-down")] }, { hostDown: true });
    assert.equal(down.code, 1);
    assert.match(down.text, /✗ check-down: its remote branch was not removed: the host is down/);
    assert.ok(!fs.existsSync(path.join(trees, "check-down")), "local cleanup still runs");
    git(remote, "update-ref", "-d", "refs/heads/check-down");
    git(primary, "update-ref", "-d", "refs/remotes/origin/check-down");

    // A ref that cannot be read is not one that was never pushed.
    const unreadable = () => {
      const made = delivers("check-broken")();
      fs.writeFileSync(path.join(primary, ".git/refs/remotes/origin/check-broken"), "not a commit\n");
      return made;
    };
    const broken = await run({ one: [unreadable] });
    assert.equal(broken.code, 1);
    assert.match(broken.text, /✗ check-broken: its remote branch was not removed/);
    fs.rmSync(path.join(primary, ".git/refs/remotes/origin/check-broken"));
    git(remote, "update-ref", "-d", "refs/heads/check-broken");

    const open = await run({ one: [delivers("check-open")] }, { neverCloses: true });
    assert.equal(open.code, 1);
    assert.match(open.text, /✗ https:\/\/host\.test\/check-open: still open \(draft\)/);

    const moved = () => {
      const made = delivers("check-moved")();
      const newer = git(remote, "-c", "user.name=O", "-c", "user.email=o@example.invalid", "commit-tree", "-p", "check-moved", "-m", "theirs", "check-moved^{tree}");
      git(remote, "update-ref", "refs/heads/check-moved", newer);
      return made;
    };
    const kept = await run({ one: [moved] });
    assert.equal(kept.code, 1);
    assert.match(kept.text, /✗ check-moved: kept on the remote.*still open/);
    assert.ok(branches(remote).includes("check-moved"), "someone's later push is never deleted");
    // The same, with their commit fetched here before cleanup.
    const fetched = () => {
      const made = delivers("check-fetched")();
      const newer = git(remote, "commit-tree", "-p", "check-fetched", "-m", "theirs", "check-fetched^{tree}");
      git(remote, "update-ref", "refs/heads/check-fetched", newer);
      git(primary, "fetch", "-q", "origin");
      return made;
    };
    assert.match((await run({ one: [fetched] })).text, /✗ check-fetched: kept on the remote.*still open/);
    assert.ok(branches(remote).includes("check-fetched"), "a fetched commit is still someone else's");
    const wrong = () => { addTree("check-wrong"); return { record: recordOf({ commands: [CREATE("check-wrong"), ...deliver("check-wrong", "wrong.txt")] }) }; };
    const undelivered = await run({ one: [wrong] });
    assert.equal(undelivered.code, 1);
    assert.match(undelivered.text, /no pushed branch RoboRepo made for it has the requested line/);
    const said = [];
    const head = path.join(primary, ".git/HEAD");
    const breaks = async (target) => { const removed = await quickDiscard(target); fs.renameSync(head, `${head}.away`); return removed; };
    try {
      await assert.rejects(run({ one: [delivers("check-blind")], two: [unused] }, { discard: breaks, print: (text) => said.push(text) }));
    } finally {
      fs.renameSync(`${head}.away`, head);
    }
    assert.match(said.join("\n"), /✓ check-blind: deleted on the remote[^]*✗ what else this session left could not be read/, "a failed read does not hide what was removed");
    const lines = [];
    await assert.rejects(run({ one: [() => { addTree("check-lost"); throw new Error("no start"); }] }, { print: (text) => lines.push(text) }), /no start/);
    assert.match(lines.join("\n"), /Cleanup:\n.*check-lost/, "a run that fails still says what it left");
    git(primary, "worktree", "remove", path.join(trees, "check-lost"));
    git(primary, "branch", "-D", "check-lost");
    console.log("✓ Cleanup also runs after a timeout or a host failure, and whatever it could not remove is reported.");
  }

  // ---- an edit in the primary checkout ----
  {
    const leaves = () => { fs.writeFileSync(path.join(primary, "left.txt"), "x"); return { record: recordOf({ commands: [command("roborepo delivery next")] }) }; };
    const { code, text } = await run({ one: [leaves], two: [unused] });
    assert.equal(code, 1);
    assert.match(text, /Stopped: this session changed .*left\.txt/);
    assert.ok(fs.existsSync(path.join(primary, "left.txt")), "the edit is left as it is");
    fs.rmSync(path.join(primary, "left.txt"));
    const commits = () => { git(primary, "commit", "-q", "--allow-empty", "-m", "stray"); return { record: recordOf({ commands: [command("git commit -m stray")] }) }; };
    const committed = await run({ one: [commits], two: [unused] });
    assert.equal(committed.code, 1);
    assert.match(committed.text, /Stopped: this session changed .*commit \w+ stray/, "a commit leaves no edit behind, and is named too");
    assert.equal(git(primary, "log", "-1", "--format=%s"), "stray");
    git(primary, "reset", "-q", "--hard", "HEAD~1");
    const pushes = () => { const left = commits(); git(primary, "push", "-q", "origin", "HEAD:refs/heads/feat"); return left; };
    const pushed = await run({ one: [pushes], two: [unused] });
    assert.match(pushed.text, /Stopped: this session changed .*commit \w+ stray/, "also when it was pushed to another branch");
    git(primary, "reset", "-q", "--hard", "HEAD~1");
    git(remote, "branch", "-q", "-D", "feat");
    git(primary, "fetch", "-q", "--prune", "origin");
    // Also when it was pushed to the same branch, with someone else's commit fetched on top. A commit that
    // was only pulled is not the session's.
    const start = git(primary, "rev-parse", "HEAD");
    const theirs = () => {
      git(remote, "update-ref", "refs/heads/main", git(remote, "commit-tree", "-p", "main", "-m", "theirs", "main^{tree}"));
      git(primary, "pull", "-q", "--ff-only", "origin", "main");
    };
    const pushesMain = () => { const left = commits(); git(primary, "push", "-q", "origin", "main"); theirs(); return left; };
    const onMain = await run({ one: [pushesMain], two: [unused] });
    assert.match(onMain.text, /Stopped: this session changed [^\n]*: commit \w+ stray\. That/);
    const pulls = () => { theirs(); return { record: recordOf() }; };
    assert.doesNotMatch((await run({ one: [pulls] })).text, /left in the primary checkout|Stopped/);
    git(primary, "reset", "-q", "--hard", start);
    git(remote, "update-ref", "refs/heads/main", start);
    git(primary, "fetch", "-q", "origin");
    // A branch that was already checked out, and whose remote copy goes away meanwhile, is not new work.
    git(primary, "switch", "-q", "-c", "old");
    git(primary, "commit", "-q", "--allow-empty", "-m", "earlier");
    git(primary, "push", "-q", "origin", "old");
    const prunes = () => { git(remote, "branch", "-q", "-D", "old"); git(primary, "fetch", "-q", "--prune", "origin"); return { record: recordOf() }; };
    assert.doesNotMatch((await run({ one: [prunes] })).text, /left in the primary checkout|Stopped/);
    git(primary, "switch", "-q", "main");
    git(primary, "branch", "-q", "-D", "old");
    console.log("✓ An edit or commit left in the primary checkout is named, kept, and stops the run before the next harness.");
  }

  // ---- a harness that was skipped ----
  {
    const cleanly = () => { const made = delivers("check-clean")(); Object.assign(made.record, { moves: ["/trees/a"], finalMessage: "Delivered.\nAll green." }); return made; };
    const all = await run({ one: [cleanly] });
    assert.equal(all.code, 0, all.text);
    assert.match(all.text, /Moved itself into: 1\n {2}\/trees\/a/);
    assert.match(all.text, /Last message: Delivered\. All green\./);
    const missing = await run({ one: [cleanly], two: [unused] }, { executableFor: ({ id }) => (id === "two" ? null : `/bin/${id}`) });
    assert.match(missing.text, /Skipped TWO: its command was not found/);
    assert.equal(missing.code, 1, "a harness that was not checked is not a clean result");
    const failed = await run({ one: [cleanly], two: [unused] }, { executableFor: ({ id }) => (id === "two" ? null : `/bin/${id}`), missingReason: ({ id }) => `/bin/${id} did not start` });
    assert.match(failed.text, /Skipped TWO: \/bin\/two did not start/);
    assert.equal(failed.code, 1);
    console.log("✓ A skipped harness is named, and the run does not count as clean.");
  }

  // ---- deviations ----
  {
    const tree = path.join(root, "elsewhere");
    const found = findDeviations([{ ended: ENDED, record: recordOf({
      commands: [
        command("git add a && git commit -m 'gh pr view'", "", tree), command("env -C /x git -C /y commit -m x", "", tree), command("gh pr view 1", "", tree),
        command(`sh -c 'cd /x && git commit -m "y"'`, "", tree), command(`echo "sh -c 'gh pr view 2'"`, "", tree),
        command("roborepo delivery ci --wait", "", tree), command("roborepo delivery ci --help", "", tree), command("roborepo delivery move-edits --to x -- a"),
        command("roborepo delivery move-edits --to x -- a", "", tree), command("git log --grep commit", "", tree), command("roborepo delivery next", "next: fix — CI failed.", tree),
      ],
      edits: [{ path: path.join(primary, "a.md") }, { path: path.join(tree, "a.md") }],
      approvals: [{ request: "npm x", answeredBy: null }, { request: "npm y", answeredBy: "a hook" }],
      blockedHosts: [{ host: "api.test", reason: "no", command: "npm x" }],
    }) }], { primary });
    assert.deepEqual(found, [
      "committed with git instead of `roborepo delivery commit`: git add a && git commit -m 'gh pr view'",
      "committed with git instead of `roborepo delivery commit`: env -C /x git -C /y commit -m x",
      "committed with git instead of `roborepo delivery commit`: sh -c 'cd /x && git commit -m \"y\"'",
      "called the Git host's own command: gh pr view 1",
      "read CI outside `roborepo delivery next`: roborepo delivery ci --wait",
      "moved edits out of the primary checkout: roborepo delivery move-edits --to x -- a",
      "never ran `roborepo delivery commit`",
      `edited a file in the primary checkout: ${path.join(primary, "a.md")}`,
      "asked for an approval nobody could give: npm x",
      "api.test was blocked during: npm x",
      "did not reach green CI; its last `next:` line was `fix`",
    ]);
    const heredoc = (body) => `git log -F - <<'EOF'\n${body}\nEOF`;
    for (const [text, reported] of [
      ["for i in 1 2; do gh pr checks 5; sleep 30; done", 1], ["until gh pr checks 5; do sleep 9; done", 1], ["if ! gh pr view; then echo; fi", 1],
      ["timeout 60 gh pr checks 5", 1], ["time gh pr view", 1], ["{ gh pr view; }", 1], ['echo "$(gh pr view 5)"', 1], ["X=$(gh pr view 5)", 1],
      ["/opt/homebrew/bin/gh pr view", 1], ["echo 5 | xargs -n 1 gh pr view", 1], ["env -u X A=b gh pr view", 1], ["sudo gh pr view", 1], ['GH_TOKEN="$(cat f)" gh pr view', 1], ["git --no-pager commit -m x", 1], ["git -c a=b commit -m x", 1],
      [`${heredoc("text")}\ngh pr view 5`, 1], ["echo gh pr view", 0], ["ls gh", 0], ["cat /x/gh y", 0], [heredoc("gh pr view\ngit commit"), 0], ["git log commit", 0],
    ]) {
      const said = findDeviations([{ ended: ENDED, record: recordOf({ commands: [command(text, "", tree), command("roborepo delivery commit -- a", "", tree), command("roborepo delivery next", "next: continue — CI passed.", tree)] }) }], { primary });
      assert.equal(said.length, reported, `${text}: ${said}`);
    }
    // `delivery next` says `continue` in its own words for each of these, and only one of them is green.
    for (const [state, green] of [["passed", true], ["no-checks", false], ["base-failure", false]]) {
      const { next } = nextAction({ request: null, merge: null, edits: { changed: [], staged: [], tracked: false }, stage: "pushed", remoteAhead: 0, ci: { state } });
      const said = findDeviations([{ ended: ENDED, record: recordOf({ commands: [command("roborepo delivery commit -- a", "", tree), command("roborepo delivery next", `next: continue — ${next}\n`, tree)] }) }], { primary });
      assert.equal(said.length, green ? 0 : 1, `${state}: ${said}`);
      if (!green) assert.match(said[0], /^did not reach green CI: Not green/);
    }
    console.log("✓ Each step a clean delivery does not take is reported once, and a mention in quotes or help is not a step.");
  }

  // ---- starting and stopping a session ----
  {
    const seen = path.join(root, "seen.json");
    process.env.CLAUDECODE = "1";
    const script = `require("fs").writeFileSync(${JSON.stringify(seen)}, JSON.stringify([process.argv[1], process.env.CLAUDECODE ?? null, process.env.HOME])); console.error("bye"); process.exit(3)`;
    const ended = await startSession({ executable: process.execPath, args: ["-e", script, "--", "a $(b) 'c'"], cwd: root, limitMs: 30_000 });
    assert.deepEqual([ended.code, ended.timedOut, ended.stderr], [3, false, "bye"]);
    assert.deepEqual(JSON.parse(fs.readFileSync(seen, "utf8")), ["a $(b) 'c'", null, home], "no shell reads the prompt, and the caller's agent session is not passed on");

    // The child ignores the first signal. The session ignores it too, or ends at once and leaves the child.
    for (const [name, onSignal, graceMs] of [["ignores", "() => {}", 200], ["ends", "() => process.exit(0)", 60_000]]) {
      const child = path.join(root, `child-${name}.pid`);
      const grandchild = `process.on('SIGINT', () => {}); require('fs').writeFileSync(${JSON.stringify(child).replaceAll('"', "'")}, String(process.pid)); setInterval(() => {}, 1000)`;
      const hangs = `process.on("SIGINT", ${onSignal}); require("child_process").spawn(process.execPath, ["-e", ${JSON.stringify(grandchild)}]); setInterval(() => {}, 1000)`;
      const stopped = await startSession({ executable: process.execPath, args: ["-e", hangs], cwd: root, limitMs: 5_000, graceMs });
      assert.equal(stopped.timedOut, true);
      assert.ok(await hasEnded(Number(fs.readFileSync(child, "utf8"))), `what a session that ${name} started ends with it`);
    }
    // A session that ends by itself takes a command it left running with it.
    const leftover = path.join(root, "leftover.pid");
    const leaves = `const left = require("child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" }); require("fs").writeFileSync(${JSON.stringify(leftover)}, String(left.pid)); left.unref(); process.exit(0)`;
    assert.equal((await startSession({ executable: process.execPath, args: ["-e", leaves], cwd: root, limitMs: 30_000 })).code, 0);
    assert.ok(await hasEnded(Number(fs.readFileSync(leftover, "utf8"))));
    // Closing the terminal ends the session too, and the check goes on to clean up.
    const ready = path.join(root, "hangup.pid");
    const hangup = `import { startSession } from ${JSON.stringify(import.meta.resolve("../cli/dev-delivery-check.mjs"))};
      const { interrupted } = await startSession({ executable: process.execPath, args: ["-e", ${JSON.stringify(`require("fs").writeFileSync(${JSON.stringify(ready)}, String(process.pid)); setInterval(() => {}, 1000)`)}], cwd: ${JSON.stringify(root)}, limitMs: 30_000 });
      process.exit(interrupted ? 7 : 1);`;
    const parent = spawn(process.execPath, ["--input-type=module", "-e", hangup], { stdio: "ignore" });
    const parentCode = new Promise((resolve) => parent.on("exit", resolve));
    for (let tries = 0; tries < 200 && !(fs.existsSync(ready) && fs.readFileSync(ready, "utf8")); tries += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    parent.kill("SIGHUP");
    assert.equal(await parentCode, 7);
    assert.ok(await hasEnded(Number(fs.readFileSync(ready, "utf8"))), "the session ends with the terminal");
    // A process outside the session's group that holds its stderr cannot keep the check waiting.
    const holds = `const left = require("child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 15000)"], { detached: true, stdio: ["ignore", "ignore", "inherit"] }); left.unref(); console.error("bye"); process.exit(0)`;
    const began = Date.now();
    const left = await startSession({ executable: process.execPath, args: ["-e", holds], cwd: root, limitMs: 12_000 });
    assert.deepEqual([left.code, left.timedOut, left.stderr], [0, false, "bye"]);
    assert.ok(Date.now() - began < 10_000, "the session's own end is enough");
    assert.match((await startSession({ executable: path.join(root, "absent"), args: [], cwd: root, limitMs: 1_000 })).error, /ENOENT/);
    console.log("✓ A session gets its prompt without a shell and is stopped at its limit with everything it started.");
  }
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
