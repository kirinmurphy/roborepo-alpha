#!/usr/bin/env node
// `roborepo dev git-fixture` and `roborepo dev sandbox-home run`: each builds only under the scratch
// store, refuses a store inside a Git checkout and a name that is not one plain folder, and
// sandbox-home runs only `init` or `setup`, with HOME, the state root, and its working folder moved
// under scratch and no terminal attached.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createGitFixture, runSandboxHome } from "../cli/dev-scratch.mjs";
import { ROBOREPO_UNSANDBOXED_SUBCOMMANDS } from "../harnesses/claude/sandbox-settings.mjs";
import { isolateGitConfig } from "./lib/git-config.mjs";

const git = (cwd, ...args) => {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
};

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-dev-scratch-")));
isolateGitConfig(root);
const store = { target: path.join(root, "scratch") };
try {
  // ---- git-fixture ----
  const plain = createGitFixture({ name: "fixtures", bareRemote: false, defaultBranch: "main", branch: null, commits: 1, store });
  assert.ok(plain.repo.startsWith(path.join(store.target, "fixtures") + path.sep), "the repo is under scratch/<name>");
  assert.equal(plain.remote, null);
  assert.deepEqual([git(plain.repo, "branch", "--show-current"), git(plain.repo, "rev-list", "--count", "HEAD")], ["main", "1"]);
  const wired = createGitFixture({ name: "fixtures", bareRemote: true, defaultBranch: "trunk", branch: "feature/x", commits: 3, store });
  assert.notEqual(path.dirname(wired.repo), path.dirname(plain.repo), "every call gets its own folder");
  assert.deepEqual([git(wired.repo, "branch", "--show-current"), git(wired.repo, "rev-list", "--count", "HEAD")], ["feature/x", "3"]);
  assert.equal(git(wired.repo, "remote", "get-url", "origin"), wired.remote);
  assert.equal(git(wired.remote, "rev-parse", "--is-bare-repository"), "true");
  assert.equal(git(wired.repo, "symbolic-ref", "refs/remotes/origin/HEAD"), "refs/remotes/origin/trunk");
  assert.equal(git(wired.repo, "rev-parse", "origin/trunk"), git(wired.repo, "rev-parse", "trunk"));
  console.log("✓ git-fixture builds a repo, and with --bare-remote its origin, under scratch/<name>, with the branches and commits asked for.");

  const checkout = path.join(root, "checkout");
  git(root, "init", "-q", checkout);
  const inside = { target: path.join(checkout, "scratch") };
  assert.throws(() => createGitFixture({ name: "fixtures", bareRemote: false, defaultBranch: "main", branch: null, commits: 1, store: inside }),
    /is inside the Git checkout .*checkout; point the scratch store outside any checkout/);
  assert.ok(!fs.existsSync(path.join(inside.target, "fixtures", "work")), "nothing is created inside a checkout");
  for (const name of ["../out", ".hidden", "a/b", ""]) {
    assert.throws(() => createGitFixture({ name, bareRemote: false, defaultBranch: "main", branch: null, commits: 1, store }), /one path segment/, `name ${JSON.stringify(name)}`);
  }
  fs.mkdirSync(path.join(root, "elsewhere"));
  fs.symlinkSync(path.join(root, "elsewhere"), path.join(store.target, "linked"));
  assert.throws(() => createGitFixture({ name: "linked", bareRemote: false, defaultBranch: "main", branch: null, commits: 1, store }), /exists and is not a folder/);
  console.log("✓ git-fixture refuses a store inside a Git checkout, a name that is not one plain folder, and a linked folder.");

  // ---- sandbox-home ----
  const cli = path.join(root, "fake-cli.mjs");
  fs.writeFileSync(cli, `console.log(JSON.stringify({ args: process.argv.slice(2), home: process.env.HOME, state: process.env.ROBOREPO_STATE_ROOT, cwd: process.cwd(),
    stdin: process.stdin.isTTY ?? false, stdout: process.stdout.isTTY ?? false, claude: process.env.CLAUDE_CONFIG_DIR ?? null, codex: process.env.CODEX_HOME ?? null }));
process.exit(process.argv[2] === "setup" ? 3 : 0);\n`);
  const lines = [];
  const write = process.stdout.write.bind(process.stdout);
  process.env.CLAUDE_CONFIG_DIR = path.join(root, "real-claude");
  process.env.CODEX_HOME = path.join(root, "real-codex");
  process.stdout.write = (chunk, ...rest) => { lines.push(String(chunk)); return true; };
  let status;
  let setupStatus;
  const quiet = console.error;
  console.error = () => {};
  try {
    status = await runSandboxHome({ name: "home-a", subcommand: "init", args: ["--yes"], store, cli });
    setupStatus = await runSandboxHome({ name: "home-a", subcommand: "setup", store, cli });
  } finally {
    process.stdout.write = write;
    console.error = quiet;
  }
  const ran = JSON.parse(lines.join("").split("\n")[0]);
  const folder = path.join(store.target, "home-a");
  assert.equal(status, 0);
  assert.equal(setupStatus, 3, "the subcommand's exit status is passed on");
  assert.deepEqual(ran, {
    args: ["init", "--yes"], home: path.join(folder, "home"), state: path.join(folder, "state"), cwd: path.join(folder, "work"),
    stdin: false, stdout: false, claude: null, codex: null,
  }, "HOME, the state root, and the working folder are under scratch/<name>, no terminal is attached, and no variable points back at a real harness home");
  for (const subcommand of ["uninstall", "update", "git", undefined]) {
    await assert.rejects(runSandboxHome({ name: "home-b", subcommand, store, cli }), /sandbox-home runs only init or setup/, `subcommand ${subcommand}`);
  }
  assert.ok(!fs.existsSync(path.join(store.target, "home-b")), "a refused subcommand creates nothing");
  await assert.rejects(runSandboxHome({ name: "../home", subcommand: "init", store, cli }), /one path segment/);
  await assert.rejects(runSandboxHome({ name: "fixtures", subcommand: "init", store: inside, cli }), /is inside the Git checkout/);
  assert.ok(!ROBOREPO_UNSANDBOXED_SUBCOMMANDS.some((entry) => entry === "dev" || entry.startsWith("dev ")), "the dev helpers always run inside the shell sandbox");
  console.log("✓ sandbox-home runs only init or setup, under a scratch HOME, state root, and working folder with no terminal, and never outside the sandbox.");
} finally {
  delete process.env.CLAUDE_CONFIG_DIR;
  delete process.env.CODEX_HOME;
  fs.rmSync(root, { recursive: true, force: true });
}
