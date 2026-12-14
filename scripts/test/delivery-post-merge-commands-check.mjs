import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isolateGitConfig } from "./lib/git-config.mjs";
import { assertSteps, createMergedScenes, step } from "./lib/merged-scene.mjs";
import { createPlanFixture } from "./lib/plan-git-fixture.mjs";
import { formatPostMerge, POST_MERGE_FILE, postMerge, readPostMergeCommands, runPostMergeCommands } from "../../modules/delivery/post-merge-commands.mjs";

// A repo's `.roborepo/post-merge.json`, read from a commit and run in order without a shell, and
// `roborepo delivery post-merge`, which runs it once a branch or plan is proven to have merged.
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-post-merge-")));
const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
isolateGitConfig(root);

try {
  const repo = path.join(root, "repo");
  git(root, "init", "-b", "main", repo);
  commit(repo, "readme.txt", "hello\n");

  // A missing file runs nothing.
  assert.deepEqual(await readPostMergeCommands(repo, "main"), { found: false, commands: [], errors: [] });
  console.log("✓ A repo without the file has no post-merge commands.");

  // Invalid files are reported and give no commands, even when some entries are valid.
  const node = process.execPath;
  for (const [content, pattern] of [
    ["{ not json", /not valid JSON/],
    [JSON.stringify({ schemaVersion: 2, commands: [] }), /schemaVersion must be 1/],
    [JSON.stringify({ schemaVersion: 1, commands: [{ name: "ok", argv: [node, "-e", ""] }, { name: "shell", argv: "rm -rf /" }] }), /commands\[1\]\.argv must be a non-empty array of strings/],
    [JSON.stringify({ schemaVersion: 1, commands: [{ name: "", argv: ["x"] }] }), /commands\[0\]\.name must be a non-empty string/],
    [JSON.stringify({ schemaVersion: 1, commands: [], shell: true }), /unknown key "shell"/],
  ]) {
    commit(repo, POST_MERGE_FILE, content);
    const read = await readPostMergeCommands(repo, "main");
    assert.equal(read.found, true);
    assert.deepEqual(read.commands, []);
    assert.match(read.errors.join("\n"), pattern);
  }
  console.log("✓ An invalid file is reported and runs nothing.");

  // A file the commit lists but Git cannot read is an error, never a repo without the file.
  const blob = git(repo, "rev-parse", `main:${POST_MERGE_FILE}`);
  const object = path.join(repo, ".git", "objects", blob.slice(0, 2), blob.slice(2));
  fs.renameSync(object, `${object}.away`);
  const unreadable = await readPostMergeCommands(repo, "main");
  fs.renameSync(`${object}.away`, object);
  assert.equal(unreadable.found, true);
  assert.equal(unreadable.errors.length, 1);
  console.log("✓ A listed file that Git cannot read is reported, not treated as missing.");

  // The file is read from the commit, not the working tree.
  const marker = path.join(root, "marker.txt");
  const commands = [
    { name: "Fails", argv: [node, "-e", "console.log('one'); console.error('two'); process.exit(3)"] },
    { name: "Writes a marker", argv: [node, "-e", `require('fs').writeFileSync(${JSON.stringify(marker)}, process.cwd())`] },
    { name: "Shell text stays an argument", argv: [node, "-e", "console.log(process.argv.at(-1))", "$(echo hi) && exit 9"] },
    { name: "Missing program", argv: [path.join(root, "no-such-program")] },
  ];
  commit(repo, POST_MERGE_FILE, JSON.stringify({ schemaVersion: 1, commands }));
  fs.writeFileSync(path.join(repo, POST_MERGE_FILE), "{ edited but uncommitted");
  const read = await readPostMergeCommands(repo, "main");
  assert.deepEqual(read, { found: true, commands, errors: [] });

  // A failing command is reported, and the commands after it still run, in order.
  const started = [];
  const results = await runPostMergeCommands(repo, read.commands, { onStart: (command) => started.push(command.name) });
  assert.deepEqual(started, commands.map((command) => command.name));
  assert.deepEqual(results.map(({ name, ok, exitCode }) => ({ name, ok, exitCode })), [
    { name: "Fails", ok: false, exitCode: 3 },
    { name: "Writes a marker", ok: true, exitCode: 0 },
    { name: "Shell text stays an argument", ok: true, exitCode: 0 },
    { name: "Missing program", ok: false, exitCode: null },
  ]);
  assert.deepEqual(results[0].tail, ["one", "two"]);
  assert.equal(fs.readFileSync(marker, "utf8"), repo, "commands run from the given checkout");
  assert.deepEqual(results[2].tail, ["$(echo hi) && exit 9"], "no shell expands the argument");
  assert.match(results[3].error, /ENOENT/);
  console.log("✓ Commands run in order without a shell; a failure is reported with its exit code and output, and the rest still run.");

  // A command that ignores SIGTERM is killed, and one whose descendant holds the output pipes open
  // is given up on; the commands after them still run.
  if (process.platform !== "win32") {
    const stuck = await runPostMergeCommands(repo, [
      { name: "Ignores SIGTERM", argv: [process.execPath, "-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"] },
      { name: "Holds the pipe", argv: ["/bin/sh", "-c", "sleep 30 & exit 0"] },
      { name: "Exits 0 on SIGTERM", argv: [process.execPath, "-e", "process.on('SIGTERM', () => process.exit(0)); setInterval(() => {}, 1000)"] },
      { name: "Next", argv: [process.execPath, "-e", ""] },
    ], { timeoutMs: 2000, graceMs: 300 });
    assert.deepEqual(stuck.map(({ name, ok }) => ({ name, ok })), [
      { name: "Ignores SIGTERM", ok: false },
      { name: "Holds the pipe", ok: false },
      { name: "Exits 0 on SIGTERM", ok: false },
      { name: "Next", ok: true },
    ]);
    assert.match(stuck[0].error, /did not finish within 2s and was stopped by SIGKILL/);
    assert.equal(stuck[1].exitCode, 0);
    assert.match(stuck[1].error, /exited 0 but a process it started still held its output open after 2s/);
    assert.equal(stuck[2].exitCode, 0);
    assert.match(stuck[2].error, /did not finish within 2s/);
    assert.doesNotMatch(stuck[2].error, /stopped/);
    console.log("✓ A command that ignores SIGTERM is killed, a held output pipe is given up on, one that exits 0 on SIGTERM still fails, and the next command runs.");
  }

  // RoboRepo's own file is valid and runs `roborepo update`.
  const own = await readPostMergeCommands(repoRoot, "HEAD");
  if (own.found) assert.deepEqual(own.commands.map((command) => command.argv), [["roborepo", "update"]]);
  const working = JSON.parse(fs.readFileSync(path.join(repoRoot, POST_MERGE_FILE), "utf8"));
  assert.deepEqual(working.commands.map((command) => command.argv), [["roborepo", "update"]]);
  console.log("✓ RoboRepo's own post-merge file lists roborepo update.");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

const fixture = createPlanFixture("roborepo-post-merge-command-");
try {
  await checkPostMergeCommand();
} finally {
  fixture.cleanup();
}

// Each scene lists one command that appends to its own marker file, so the marker says how often the
// commands ran.
async function checkPostMergeCommand() {
  const { mergedScene, hostFor, addPlan } = createMergedScenes(fixture);
  const markerOf = (name) => path.join(fixture.tmp, `${name}-marker`);
  const count = (name) => (fs.existsSync(markerOf(name)) ? fs.readFileSync(markerOf(name), "utf8").length : 0);
  const append = (name) => ({ name: "Count", argv: [process.execPath, "-e", `require('fs').appendFileSync(${JSON.stringify(markerOf(name))}, 'x')`] });
  // `updated` fast-forwards the primary checkout, as `roborepo delivery update-main` does first.
  const sceneFor = (name, { updated = true, commands = [append(name)], ...options } = {}) => {
    const scene = mergedScene(name, { postMerge: { schemaVersion: 1, commands }, ...options });
    if (updated) fixture.git(scene.root, "pull", "--quiet", "--ff-only", "origin", "main");
    return scene;
  };
  const run = (scene, { plan = null, onCommandStart, ...host } = {}) => postMerge({
    cwd: scene.root, plan, branch: plan ? null : scene.branch, deps: { forge: async () => hostFor(scene, host), ...(onCommandStart ? { onCommandStart } : {}) },
  });

  // A merged branch.
  let scene = sceneFor("branch");
  const started = [];
  let report = await run(scene, { onCommandStart: (command) => started.push(command.name) });
  assertSteps(report, { base: "ok", target: "ok", "merge-evidence": "ok", landing: "ok", ci: "ok", "post-merge": "ok" });
  assert.deepEqual([count("branch"), started, report.ok, report.safeToArchive], [1, ["Count"], true, true]);
  assert.ok(fs.existsSync(scene.worktree.path), "nothing is cleaned up");
  assert.match(formatPostMerge(report), /→ Post-merge commands are done; settle the post-merge checks next$/);
  console.log("✓ The commands run once for a merged branch, and its worktree stays.");

  // The local base is behind: refused, naming update-main, and not moved.
  scene = sceneFor("behind", { updated: false });
  const before = fixture.git(scene.root, "rev-parse", "main");
  report = await run(scene);
  assertSteps(report, { base: "refused", target: "not-run", "post-merge": "not-run" });
  assert.match(step(report, "base").summary, /run roborepo delivery update-main origin --base main, then rerun/);
  assert.equal(fixture.git(scene.root, "rev-parse", "main"), before, "the base is never moved");
  assert.equal(count("behind"), 0);
  console.log("✓ A local base behind the remote is refused, naming update-main, and is not moved.");

  // The local base has a commit the remote lacks.
  scene = sceneFor("ahead");
  fixture.commit(scene.root, "Unpushed", { "unpushed.txt": "local\n" });
  report = await run(scene);
  assertSteps(report, { base: "ok", ci: "ok", "post-merge": "refused" });
  assert.match(step(report, "post-merge").summary, /local main is at .*, not origin\/main/);
  assert.deepEqual([count("ahead"), report.safeToArchive], [0, false]);

  // Another session moves the local base, or the remote's tracking ref, while the merge is being proven.
  scene = sceneFor("moved-local");
  report = await run(scene, { onRuns: () => fixture.commit(scene.root, "Late local", { "late.txt": "local\n" }) });
  assertSteps(report, { ci: "ok", "post-merge": "refused" });
  scene = sceneFor("moved-remote");
  report = await run(scene, { onRuns: () => fixture.git(scene.root, "update-ref", "refs/remotes/origin/main", scene.head) });
  assertSteps(report, { ci: "ok", "post-merge": "refused" });
  assert.match(step(report, "post-merge").summary, /origin\/main moved from .* during this run/);
  assert.deepEqual([count("moved-local"), count("moved-remote")], [0, 0]);

  // A tag named like the base does not hide that the base is checked out.
  scene = sceneFor("tagged");
  fixture.git(scene.root, "tag", "main");
  assertSteps(await run(scene), { "post-merge": "ok" });

  // The primary checkout has another branch out, so its files are not the merged base's.
  scene = sceneFor("other-branch");
  fixture.git(scene.root, "switch", "--quiet", "-c", "topic");
  report = await run(scene);
  assertSteps(report, { "post-merge": "refused" });
  assert.match(step(report, "post-merge").summary, /does not have main checked out/);
  assert.equal(count("other-branch"), 0);

  // An uncommitted edit to a tracked file means the checkout's files are not the merged commit's.
  scene = sceneFor("dirty");
  fs.appendFileSync(path.join(scene.root, ".roborepo", "post-merge.json"), "\n");
  report = await run(scene);
  assertSteps(report, { "post-merge": "refused" });
  assert.match(step(report, "post-merge").summary, /has uncommitted edits to \.roborepo\/post-merge\.json/);
  assert.equal(count("dirty"), 0);

  // The shared Git runner cannot see edits inside a submodule, so a checkout with one is refused.
  scene = sceneFor("submodule");
  fs.writeFileSync(path.join(scene.root, ".gitmodules"), "");
  report = await run(scene);
  assertSteps(report, { "post-merge": "refused" });
  assert.match(step(report, "post-merge").summary, /has submodules/);
  assert.equal(count("submodule"), 0);
  console.log("✓ Nothing runs while the primary checkout's files are not exactly the merged base.");

  // No merged pull request, and failed CI for the merged commit.
  scene = sceneFor("unmerged");
  const open = fixture.worktree(scene.root, "feature/open");
  fixture.commit(open.path, "Open work", { "open.txt": "open\n" });
  report = await postMerge({ cwd: scene.root, branch: "feature/open", deps: { forge: async () => hostFor(scene) } });
  assertSteps(report, { "merge-evidence": "refused", "post-merge": "not-run" });
  report = await run(scene, { runs: [{ id: 7, name: "check", status: "completed", conclusion: "failure", url: "https://example.test/runs/7" }] });
  assertSteps(report, { ci: "refused", "post-merge": "not-run" });
  assert.equal(count("unmerged"), 0);
  console.log("✓ An unmerged branch and a failed CI run are refused before any command runs.");

  // A failing command is reported, and the ones after it still run.
  scene = sceneFor("fails", { commands: [{ name: "Fails", argv: [process.execPath, "-e", "process.exit(4)"] }, { name: "Missing", argv: ["roborepo-no-such-program"] }, append("fails")] });
  report = await run(scene);
  assertSteps(report, { "post-merge": "failed" });
  // A command with a stop reason is named by that reason, not by an exit code.
  assert.match(step(report, "post-merge").summary, /2 of 3 commands failed: Fails \(exit 4\), Missing \(spawn roborepo-no-such-program ENOENT\)/);
  assert.deepEqual([count("fails"), report.ok, report.safeToArchive], [1, false, false]);

  // An invalid file runs nothing, and a repo without one has nothing to run.
  scene = sceneFor("invalid", { commands: [append("invalid"), { name: "Shell", argv: "echo hi" }] });
  report = await run(scene);
  assertSteps(report, { "post-merge": "failed" });
  assert.match(step(report, "post-merge").summary, /invalid or unreadable, so no command ran/);
  assert.equal(count("invalid"), 0);
  scene = mergedScene("no-file");
  fixture.git(scene.root, "pull", "--quiet", "--ff-only", "origin", "main");
  report = await run(scene);
  assertSteps(report, { "post-merge": "skipped" });
  assert.equal(report.safeToArchive, true);
  console.log("✓ Failed commands and an invalid file are reported; a repo without the file has nothing to run.");

  // Plans: a landed one in review, the same one once completed, and ones that cannot be proven.
  scene = sceneFor("plan", { store: true });
  addPlan(scene, { id: "rev12345", lifecycle: "review" });
  report = await run(scene, { plan: "rev12345" });
  assertSteps(report, { target: "ok", "merge-evidence": "skipped", landing: "ok", ci: "ok", "post-merge": "ok" });
  assert.equal(step(report, "ci").evidence.commit, scene.merge, "CI is read for the commit that absorbed the branch");
  report = await run(scene);
  assertSteps(report, { target: "refused" });
  assert.match(step(report, "target").summary, /\/plan-close rev12345/, "by branch, the plan that owns it is named");
  addPlan(scene, { id: "act12345", lifecycle: "active", worktree: "elsewhere" });
  report = await run(scene, { plan: "act12345" });
  assertSteps(report, { target: "refused" });
  assert.match(step(report, "target").summary, /is in active\/, not review\/ or completed\//);
  assert.equal(count("plan"), 1);

  scene = sceneFor("completed", { store: true });
  addPlan(scene, { id: "cmp12345", lifecycle: "completed", absorbingCommit: scene.merge });
  report = await run(scene, { plan: "cmp12345" });
  assertSteps(report, { landing: "ok", "post-merge": "ok" });
  fixture.git(scene.root, "worktree", "remove", "--force", scene.worktree.path);
  report = await run(scene, { plan: "cmp12345" });
  assertSteps(report, { landing: "skipped", "post-merge": "ok" });
  assert.equal(count("completed"), 2, "a retry after closing works, with the worktree or without it");
  console.log("✓ The commands run for a landed plan in review and for a completed one; a branch a plan owns and an active plan are refused.");

  scene = sceneFor("plan-unlanded", { store: true });
  const unlanded = fixture.worktree(scene.root, "feature/unlanded");
  fixture.commit(unlanded.path, "Not merged", { "unlanded.txt": "x\n" });
  addPlan(scene, { id: "unl12345", lifecycle: "review", worktree: unlanded.name });
  report = await run(scene, { plan: "unl12345" });
  assertSteps(report, { landing: "refused", "post-merge": "not-run" });
  addPlan(scene, { id: "gon12345", lifecycle: "review", worktree: "long-gone" });
  report = await run(scene, { plan: "gon12345" });
  assertSteps(report, { landing: "refused", "post-merge": "not-run" });
  assert.match(step(report, "landing").summary, /worktree long-gone has no branch that can be read/);
  // A recorded commit is checked, not trusted: the unmerged branch's commit is not in the base.
  addPlan(scene, { id: "bad12345", lifecycle: "review", worktree: "long-gone", absorbingCommit: fixture.git(unlanded.path, "rev-parse", "HEAD") });
  report = await run(scene, { plan: "bad12345" });
  assertSteps(report, { landing: "refused" });
  assert.equal(count("plan-unlanded"), 0);
  addPlan(scene, { id: "rec12345", lifecycle: "review", worktree: "long-gone", absorbingCommit: scene.merge });
  report = await run(scene, { plan: "rec12345" });
  assertSteps(report, { landing: "skipped", ci: "ok", "post-merge": "ok" });
  assert.equal(count("plan-unlanded"), 1);
  console.log("✓ A plan in review whose landing cannot be proven is refused; with its branch gone, a recorded absorbing commit in the base proves it.");

  // The command line needs exactly one target.
  for (const args of [[], ["--plan", "a", "--branch", "b"], ["--branch", "b", "extra"]]) {
    const result = fixture.roborepo(["delivery", "post-merge", ...args], { cwd: scene.root });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Usage: roborepo delivery post-merge \(--plan <id> \| --branch <name>\)/);
  }
  console.log("✓ The command takes exactly one of --plan and --branch.");
}

function commit(repo, file, content) {
  fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  fs.writeFileSync(path.join(repo, file), content);
  git(repo, "add", file);
  git(repo, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-m", `Write ${file}`);
}

// An inherited GIT_DIR or GIT_WORK_TREE (a hook's environment) would point these fixture commands at
// the invoking repository instead of the temporary one.
function git(cwd, ...args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|PREFIX)$/.test(name)));
  const result = spawnSync("git", args, { cwd, env, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}
