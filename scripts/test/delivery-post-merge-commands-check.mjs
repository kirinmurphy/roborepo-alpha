import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isolateGitConfig } from "./lib/git-config.mjs";
import { POST_MERGE_FILE, readPostMergeCommands, runPostMergeCommands } from "../../modules/delivery/post-merge-commands.mjs";

// A repo's `.roborepo/post-merge.json`, read from a commit and run in order without a shell.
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
