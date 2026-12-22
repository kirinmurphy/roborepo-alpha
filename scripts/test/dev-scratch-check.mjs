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

// Inherited repo-location variables (`GIT_DIR`, `GIT_WORK_TREE`, …) would point this at another repo
// than the fixture `cwd` names; the test sets its own overrides on `process.env` only around the call
// under test.
const git = (cwd, ...args) => {
  // The isolated config `isolateGitConfig` points at stays.
  const kept = new Set(["GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM"]);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_") || kept.has(key)));
  const result = spawnSync("git", args, { cwd, encoding: "utf8", env });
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
  assert.ok(!fs.existsSync(inside.target), "nothing is created inside a checkout, not even the store");
  for (const name of ["../out", ".hidden", "a/b", ""]) {
    assert.throws(() => createGitFixture({ name, bareRemote: false, defaultBranch: "main", branch: null, commits: 1, store }), /one path segment/, `name ${JSON.stringify(name)}`);
  }
  fs.mkdirSync(path.join(root, "elsewhere"));
  fs.symlinkSync(path.join(root, "elsewhere"), path.join(store.target, "linked"));
  assert.throws(() => createGitFixture({ name: "linked", bareRemote: false, defaultBranch: "main", branch: null, commits: 1, store }), /exists and is not a folder/);
  console.log("✓ git-fixture refuses a store inside a Git checkout, a name that is not one plain folder, and a linked folder.");

  // An inherited GIT_INDEX_FILE or injected config would point the fixture's Git outside scratch.
  const outsideIndex = path.join(root, "outside-index");
  const hooks = path.join(root, "outside-hooks");
  fs.mkdirSync(hooks);
  fs.writeFileSync(path.join(hooks, "pre-commit"), `#!/bin/sh\ntouch ${JSON.stringify(path.join(root, "hook-ran"))}\n`, { mode: 0o755 });
  const saved = { ...process.env };
  Object.assign(process.env, { GIT_INDEX_FILE: outsideIndex, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.hooksPath", GIT_CONFIG_VALUE_0: hooks });
  try {
    createGitFixture({ name: "fixtures", bareRemote: false, defaultBranch: "main", branch: null, commits: 1, store });
  } finally {
    for (const key of ["GIT_INDEX_FILE", "GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0"]) if (key in saved) process.env[key] = saved[key]; else delete process.env[key];
  }
  assert.ok(!fs.existsSync(outsideIndex), "an inherited index file is not written");
  assert.ok(!fs.existsSync(path.join(root, "hook-ran")), "an injected hooks path does not run");
  console.log("✓ git-fixture drops inherited GIT_ variables, so no outside index or hook is used.");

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
  for (const subcommand of ["update", "uninstall", "git", undefined]) {
    await assert.rejects(runSandboxHome({ name: "home-b", subcommand, store, cli }), /sandbox-home runs only init or setup/, `subcommand ${subcommand}`);
  }
  assert.ok(!fs.existsSync(path.join(store.target, "home-b")), "a refused subcommand creates nothing");
  await assert.rejects(runSandboxHome({ name: "../home", subcommand: "init", store, cli }), /one path segment/);
  await assert.rejects(runSandboxHome({ name: "fixtures", subcommand: "init", store: inside, cli }), /is inside the Git checkout/);
  // A reused folder whose `state` is a link, or whose saved workspace points outside, is refused.
  const realState = path.join(root, "real-state");
  fs.mkdirSync(realState);
  fs.mkdirSync(path.join(store.target, "home-c"));
  fs.symlinkSync(realState, path.join(store.target, "home-c", "state"));
  await assert.rejects(runSandboxHome({ name: "home-c", subcommand: "init", store, cli }), /home-c\/state is not a plain folder/);
  fs.mkdirSync(path.join(store.target, "home-d", "state"), { recursive: true });
  fs.writeFileSync(path.join(store.target, "home-d", "state", "workspace-root.json"), JSON.stringify({ workspaceRoot: path.join(root, "real-workspace") }));
  await assert.rejects(runSandboxHome({ name: "home-d", subcommand: "init", store, cli }), /points the workspace at .*real-workspace, outside/);
  // A relative value is resolved from `work`, where the child runs, so a link there cannot lead out.
  fs.mkdirSync(path.join(store.target, "home-e", "state"), { recursive: true });
  fs.mkdirSync(path.join(store.target, "home-e", "work"));
  fs.mkdirSync(path.join(root, "linked-workspace"));
  fs.symlinkSync(path.join(root, "linked-workspace"), path.join(store.target, "home-e", "work", "link"));
  fs.writeFileSync(path.join(store.target, "home-e", "state", "workspace-root.json"), JSON.stringify({ workspaceRoot: "link" }));
  await assert.rejects(runSandboxHome({ name: "home-e", subcommand: "init", store, cli }), /points the workspace at .*linked-workspace, outside/);
  // With no pointer, the state root's default workspace is checked, and so are the folders setup writes into.
  fs.mkdirSync(path.join(store.target, "home-f", "state"), { recursive: true });
  fs.mkdirSync(path.join(root, "outside-default"));
  fs.symlinkSync(path.join(root, "outside-default"), path.join(store.target, "home-f", "state", "workspace"));
  await assert.rejects(runSandboxHome({ name: "home-f", subcommand: "init", store, cli }), /home-f\/state\/workspace leads to .*outside-default, outside/);
  fs.mkdirSync(path.join(store.target, "home-g", "state", "workspace"), { recursive: true });
  fs.mkdirSync(path.join(root, "outside-mcp"));
  fs.symlinkSync(path.join(root, "outside-mcp"), path.join(store.target, "home-g", "state", "workspace", "mcp"));
  await assert.rejects(runSandboxHome({ name: "home-g", subcommand: "init", store, cli }), /workspace\/mcp leads to .*outside-mcp, outside/);
  // workspace.json names a packages folder outside, which setup ignores for `packages`; that is the folder checked.
  fs.mkdirSync(path.join(store.target, "home-h", "state", "workspace"), { recursive: true });
  fs.writeFileSync(path.join(store.target, "home-h", "state", "workspace", "workspace.json"), JSON.stringify({ directories: { packages: "/elsewhere" } }));
  fs.mkdirSync(path.join(root, "outside-packages"));
  fs.symlinkSync(path.join(root, "outside-packages"), path.join(store.target, "home-h", "state", "workspace", "packages"));
  await assert.rejects(runSandboxHome({ name: "home-h", subcommand: "init", store, cli }), /workspace\/packages leads to .*outside-packages, outside/, "the packages folder setup uses is checked");
  assert.ok(!fs.existsSync(path.join(root, "outside-mcp", "servers.json")), "nothing is written through a refused link");
  // A link to a file that does not exist yet still leads outside: setup would create the file there.
  for (const [name, file] of [["home-i", "workspace.json"], ["home-j", "mcp/servers.json"]]) {
    const linkPath = path.join(store.target, name, "state", "workspace", file);
    fs.mkdirSync(path.dirname(linkPath), { recursive: true });
    const missing = path.join(root, `missing-${name}`, path.basename(file));
    fs.mkdirSync(path.dirname(missing));
    fs.symlinkSync(missing, linkPath);
    await assert.rejects(runSandboxHome({ name, subcommand: "init", store, cli }), new RegExp(`${file.replace("/", "\\/").replace(".", "\\.")} leads to .*missing-${name}.*, outside`), `a dangling link at ${file} is refused`);
    assert.ok(!fs.existsSync(missing), `nothing is created through a dangling ${file} link`);
  }
  // A relative link target is read from the link's real folder: here `state/workspace` is itself a link
  // to `w`, so `../../w.json` from `w/workspace.json` leaves the sandbox folder, though it would not
  // from `state/workspace`.
  fs.mkdirSync(path.join(store.target, "home-k", "w"), { recursive: true });
  fs.mkdirSync(path.join(store.target, "home-k", "state"));
  fs.symlinkSync(path.join(store.target, "home-k", "w"), path.join(store.target, "home-k", "state", "workspace"));
  fs.symlinkSync("../../w.json", path.join(store.target, "home-k", "w", "workspace.json"));
  await assert.rejects(runSandboxHome({ name: "home-k", subcommand: "init", store, cli }), /workspace\.json leads to .*\/w\.json, outside/, "a relative link is read from its real folder");
  assert.ok(!fs.existsSync(path.join(store.target, "w.json")), "nothing is created outside through the relative link");
  fs.writeFileSync(path.join(store.target, "home-d", "state", "workspace-root.json"), JSON.stringify({ workspaceRoot: path.join(store.target, "home-d", "workspace") }));
  console.error = () => {};
  process.stdout.write = () => true;
  try {
    assert.equal(await runSandboxHome({ name: "home-d", subcommand: "init", store, cli }), 0, "a saved workspace inside the folder is kept");
  } finally {
    process.stdout.write = write;
    console.error = quiet;
  }
  console.log("✓ sandbox-home refuses a linked child folder and a saved workspace outside its folder.");
  assert.ok(!ROBOREPO_UNSANDBOXED_SUBCOMMANDS.some((entry) => entry === "dev" || entry.startsWith("dev ")), "the dev helpers always run inside the shell sandbox");
  console.log("✓ sandbox-home runs only init or setup, under a scratch HOME, state root, and working folder with no terminal, and never outside the sandbox.");
} finally {
  delete process.env.CLAUDE_CONFIG_DIR;
  delete process.env.CODEX_HOME;
  fs.rmSync(root, { recursive: true, force: true });
}
