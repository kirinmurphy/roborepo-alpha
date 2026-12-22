// Throwaway environments under the agent scratch store, for checks that need a Git repo or a home
// folder that nobody uses: `roborepo dev git-fixture` and `roborepo dev sandbox-home run`. Both run
// inside the harness's shell sandbox (neither is in ROBOREPO_UNSANDBOXED_SUBCOMMANDS), write only
// under the scratch store, and refuse to place anything inside a real checkout.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { repoRoot, requireDevelopmentCheckout } from "./paths.mjs";
import { workspacePackagesFolder } from "./roots.mjs";
import { stateDir } from "./state-paths.mjs";
import { openFreshFolder, openScratchFolder } from "./scratch.mjs";
import { SCRATCH_STORE_ID, findRetentionStore } from "../../modules/retention/index.mjs";

const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const BRANCH_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/;
const GIT_FIXTURE_USAGE = "usage: roborepo dev git-fixture <name> [--bare-remote] [--default-branch <branch>] [--branch <branch>] [--commits <n>]";
const SANDBOX_HOME_USAGE = "usage: roborepo dev sandbox-home run <name> -- <init|setup> [<args>…]";
const SANDBOX_HOME_SUBCOMMANDS = new Set(["init", "setup"]);

// The named scratch folder, refused when it resolves outside the store (a sandboxed shell can write
// the store and replace a folder with a link) or sits inside a Git checkout, where a fixture's
// commits and an install's writes would land in a real repo.
function scratchFolder(name, { store = findRetentionStore(stateDir, SCRATCH_STORE_ID) } = {}) {
  if (!NAME_PATTERN.test(name ?? "")) throw new Error("<name> is one path segment: letters, digits, '.', '_', '-', starting with a letter or digit");
  // Checked before anything is created or touched, from the nearest folder that already exists.
  refuseInsideCheckout(path.join(store.target, name));
  const folder = openScratchFolder(store.target, name);
  const root = fs.realpathSync(store.target);
  const resolved = fs.realpathSync(folder);
  if (!resolved.startsWith(root + path.sep)) throw new Error(`${folder} resolves outside the scratch store; refusing to use it`);
  refuseInsideCheckout(resolved);
  return resolved;
}

function refuseInsideCheckout(target) {
  let existing = path.resolve(target);
  while (!fs.existsSync(existing) && path.dirname(existing) !== existing) existing = path.dirname(existing);
  const inside = spawnSync("git", ["-C", existing, "rev-parse", "--show-toplevel"], { encoding: "utf8", env: isolatedGitEnv() });
  if (inside.status === 0) throw new Error(`${target} is inside the Git checkout ${inside.stdout.trim()}; point the scratch store outside any checkout`);
}

// A folder under `folder`, created if missing, refused when it is a link or resolves outside it: a
// reused scratch folder may hold a `state` link that points at a real state root.
function childFolder(folder, name) {
  const dir = path.join(folder, name);
  const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (stat && !stat.isDirectory()) throw new Error(`${dir} is not a plain folder; remove it and run again`);
  if (!stat) fs.mkdirSync(dir);
  if (fs.realpathSync(dir) !== dir) throw new Error(`${dir} resolves outside ${folder}; remove it and run again`);
  return dir;
}

// Git with no user or system config, so a user's hooks, templates, and signing settings never run
// on a fixture. Every inherited GIT_ variable goes too: GIT_DIR, GIT_INDEX_FILE, GIT_TEMPLATE_DIR, or
// GIT_CONFIG_PARAMETERS (`core.hooksPath`) would point the fixture's Git at something outside it.
function isolatedGitEnv() {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
  return { ...env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: path.join(path.sep, "dev", "null"), GIT_TERMINAL_PROMPT: "0" };
}

function git(cwd, args) {
  const result = spawnSync("git", ["-c", "user.name=RoboRepo Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", ...args],
    { cwd, encoding: "utf8", env: isolatedGitEnv() });
  if (result.status !== 0) throw new Error(`git ${args[0]} failed: ${(result.stderr || result.error?.message || "").trim()}`);
  return result.stdout.trim();
}

function parseGitFixtureArgs(args) {
  const options = { bareRemote: false, defaultBranch: "main", branch: null, commits: 1 };
  const names = [];
  const seen = new Set();
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (!arg.startsWith("-")) { names.push(arg); continue; }
    if (seen.has(arg)) throw new Error(GIT_FIXTURE_USAGE);
    seen.add(arg);
    if (arg === "--bare-remote") { options.bareRemote = true; continue; }
    const value = args[index + 1];
    index += 1;
    if (value === undefined || value.startsWith("-")) throw new Error(GIT_FIXTURE_USAGE);
    if (arg === "--default-branch" && BRANCH_PATTERN.test(value)) options.defaultBranch = value;
    else if (arg === "--branch" && BRANCH_PATTERN.test(value)) options.branch = value;
    else if (arg === "--commits" && /^[1-9][0-9]?$/.test(value)) options.commits = Number(value);
    else throw new Error(GIT_FIXTURE_USAGE);
  }
  if (names.length !== 1 || options.branch === options.defaultBranch) throw new Error(GIT_FIXTURE_USAGE);
  return { name: names[0], ...options };
}

// A new repo in a fresh folder under scratch/<name>: `--commits` commits on the default branch, then,
// with `--bare-remote`, a bare clone wired up as `origin`, then `--branch` checked out from the tip.
// Returns { repo, remote }.
export function createGitFixture({ name, bareRemote, defaultBranch, branch, commits, store }) {
  const folder = openFreshFolder(scratchFolder(name, { store }));
  const repo = path.join(folder, "work");
  git(folder, ["init", "-q", "-b", defaultBranch, repo]);
  for (let index = 1; index <= commits; index += 1) {
    fs.writeFileSync(path.join(repo, "README.md"), `Fixture commit ${index}\n`);
    git(repo, ["add", "README.md"]);
    git(repo, ["commit", "-q", "-m", `Fixture commit ${index}`]);
  }
  let remote = null;
  if (bareRemote) {
    remote = path.join(folder, "remote.git");
    git(folder, ["clone", "-q", "--bare", repo, remote]);
    git(repo, ["remote", "add", "origin", remote]);
    git(repo, ["fetch", "-q", "origin"]);
    git(repo, ["branch", "-q", "--set-upstream-to", `origin/${defaultBranch}`, defaultBranch]);
    git(repo, ["remote", "set-head", "origin", defaultBranch]);
  }
  if (branch) git(repo, ["switch", "-q", "-c", branch]);
  return { repo, remote };
}

// stdout carries only the repo path, so `repo=$(roborepo dev git-fixture <name>)` works.
export function devGitFixtureCommand(args = []) {
  requireDevelopmentCheckout("roborepo dev git-fixture");
  try {
    const fixture = createGitFixture(parseGitFixtureArgs(args));
    if (fixture.remote) console.error(`bare remote (origin): ${fixture.remote}`);
    console.log(fixture.repo);
  } catch (error) {
    console.error(error.message.startsWith("usage:") ? error.message : `dev git-fixture: ${error.message}`);
    process.exitCode = error.message.startsWith("usage:") ? 2 : 1;
  }
}

// Variables that could point the run at a real harness home, workspace, or app folder even with
// HOME moved.
const HOME_OVERRIDES = ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME", "USERPROFILE",
  "ROBOREPO_WORKSPACE_ROOT", "ROBOREPO_APP_ROOT"];

// `init` or `setup`, run with HOME, the state root, and the working directory under scratch/<name>,
// and with no terminal attached: given one, `init` opens the portal. Returns the child's exit status.
export async function runSandboxHome({ name, subcommand, args = [], store, cli = path.join(repoRoot, "scripts", "cli", "main.mjs") }) {
  if (!SANDBOX_HOME_SUBCOMMANDS.has(subcommand)) {
    throw new Error(`sandbox-home runs only ${[...SANDBOX_HOME_SUBCOMMANDS].join(" or ")}, not ${JSON.stringify(subcommand ?? "")}`);
  }
  const folder = scratchFolder(name, { store });
  const [home, state, work] = ["home", "state", "work"].map((child) => childFolder(folder, child));
  // A reused state root may already name a workspace; the child would write there.
  const inside = (target) => target === folder || target.startsWith(folder + path.sep);
  const saved = readSavedWorkspace(state, work);
  if (saved && !inside(saved)) {
    throw new Error(`${path.join(state, "workspace-root.json")} points the workspace at ${saved}, outside ${folder}; remove it and run again`);
  }
  // `setup` creates the workspace the child selects (the saved one, or the state root's default) and
  // writes into its folders, so a link planted in a reused folder must not lead any of them outside.
  const workspace = saved ?? path.join(state, "workspace");
  for (const entry of ["", "workspace.json", "skills", "commands", "mcp", "mcp/servers.json", workspacePackagesFolder(workspace), "overrides"]) {
    const target = resolveExisting(path.join(workspace, entry));
    if (!inside(target)) throw new Error(`${path.join(workspace, entry)} leads to ${target}, outside ${folder}; remove the link and run again`);
  }
  const env = { ...process.env, HOME: home, ROBOREPO_STATE_ROOT: state };
  for (const key of HOME_OVERRIDES) delete env[key];
  console.error(`sandbox home: ${folder}`);
  const child = spawn(process.execPath, [cli, subcommand, ...args], { cwd: work, env, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.pipe(process.stdout);
  child.stderr.pipe(process.stderr);
  return new Promise((resolve) => {
    child.on("error", (error) => { console.error(`dev sandbox-home: ${error.message}`); resolve(1); });
    child.on("close", (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
}

// The workspace a state root's workspace-root.json names, with links resolved as far as they exist,
// or null when it names none.
// The child resolves a relative value from its working directory, `work`, so it is checked from there.
function readSavedWorkspace(state, work) {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(path.join(state, "workspace-root.json"), "utf8"));
  } catch {
    return null;
  }
  if (!data?.workspaceRoot) return null;
  return resolveExisting(path.resolve(work, String(data.workspaceRoot)));
}

// `target` with links resolved as far as it exists; the missing rest is appended as written.
// A link whose target is missing is followed too: writing through it creates that target.
function resolveExisting(target, hops = 0) {
  let existing = path.resolve(target);
  const tail = [];
  while (!fs.existsSync(existing) && path.dirname(existing) !== existing) {
    const link = danglingLink(existing);
    if (link !== null) {
      if (hops >= 40) throw new Error(`${existing} goes through too many links`);
      // The system reads a relative target from the link's real folder, which a link above it can move.
      return resolveExisting(path.join(path.resolve(fs.realpathSync(path.dirname(existing)), link), ...tail), hops + 1);
    }
    tail.unshift(path.basename(existing));
    existing = path.dirname(existing);
  }
  return path.join(fs.realpathSync(existing), ...tail);
}

// The target `entry` names when it is a link (here, always a dangling one), or null.
function danglingLink(entry) {
  try {
    return fs.lstatSync(entry).isSymbolicLink() ? fs.readlinkSync(entry) : null;
  } catch {
    return null;
  }
}


export async function devSandboxHomeCommand(args = []) {
  requireDevelopmentCheckout("roborepo dev sandbox-home");
  const separator = args.indexOf("--");
  const head = separator === -1 ? args : args.slice(0, separator);
  const [subcommand, ...rest] = separator === -1 ? [] : args.slice(separator + 1);
  if (head[0] !== "run" || head.length !== 2 || separator === -1) {
    console.error(SANDBOX_HOME_USAGE);
    process.exitCode = 2;
    return;
  }
  try {
    process.exitCode = await runSandboxHome({ name: head[1], subcommand, args: rest });
  } catch (error) {
    console.error(`dev sandbox-home: ${error.message}`);
    process.exitCode = 1;
  }
}
