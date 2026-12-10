#!/usr/bin/env node
// Proves the repo-write-scope PreToolUse hook decides the write boundary correctly.
//
// The boundary is "the repository the session is working in", which cannot be expressed as a
// permission rule — Claude's rule paths are literal and no anchor resolves to the current
// repository — so it lives in a hook and is only checkable by running it.
//
// The case that motivates the whole thing is "sibling repository": two checkouts under one parent
// are indistinguishable to a path glob, so the old `~/projects/**` scope let an agent working in
// one write into the other without prompting. That case is the reason this file exists; the rest
// guard the edges around it.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { seedHookSnapshot } from "./lib/hook-snapshot.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const hook = path.join(repoRoot, "globals/harnesses/claude/hooks/repo-write-scope.mjs");

// Real checkouts on disk: the hook finds a root by looking for `.git`, so a fixture needs one.
// `.git` is a directory in a normal checkout and a FILE in a linked worktree, and both must
// resolve to their own root — a worktree writing into its primary checkout is an outside-repo
// write, not an inside one.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-write-scope-"));
const repoA = path.join(tmp, "repo-a");
const repoB = path.join(tmp, "repo-b");
const worktree = path.join(tmp, "worktree-a");
fs.mkdirSync(path.join(repoA, "src"), { recursive: true });
fs.mkdirSync(repoB, { recursive: true });
fs.mkdirSync(worktree, { recursive: true });
fs.mkdirSync(path.join(repoA, ".git"), { recursive: true });
fs.mkdirSync(path.join(repoB, ".git"), { recursive: true });
fs.writeFileSync(path.join(worktree, ".git"), `gitdir: ${path.join(repoA, ".git/worktrees/wt")}\n`);

// The hook reads the permission manifest from the snapshot under the state root, so every call
// gets a state root that holds one unless a case passes its own.
const defaultState = seedHookSnapshot(path.join(tmp, "default-state"));

function decide(cwd, filePath, env = {}, toolName = "Write") {
  const result = spawnSync(process.execPath, [hook], {
    input: JSON.stringify({ cwd, tool_name: toolName, tool_input: { file_path: filePath } }),
    encoding: "utf8",
    env: { ...process.env, ROBOREPO_STATE_ROOT: defaultState, ...env },
  });
  assert.equal(result.status, 0, `hook exited ${result.status}: ${result.stderr}`);
  if (!result.stdout.trim()) return "defer";
  return JSON.parse(result.stdout).hookSpecificOutput.permissionDecision;
}

// A REAL git repository with a REAL linked worktree, built with git itself. The family resolution
// reads `.git`, `commondir`, and `.git/worktrees/*/gitdir` directly rather than spawning git, so
// the fixture has to be genuine — hand-written pointer files would test the parser against this
// test's own assumptions about the format instead of against git's actual output.
const git = (cwd, ...args) => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout.trim();
};

const realRepo = path.join(tmp, "real-repo");
fs.mkdirSync(realRepo, { recursive: true });
git(realRepo, "init", "-q", "-b", "main");
git(realRepo, "config", "user.email", "test@example.com");
git(realRepo, "config", "user.name", "Test");
fs.writeFileSync(path.join(realRepo, "README.md"), "x\n");
git(realRepo, "add", "README.md");
git(realRepo, "commit", "-qm", "init");

const realWorktree = path.join(tmp, "real-worktree");
git(realRepo, "worktree", "add", "-q", "-b", "feature", realWorktree);

const secondWorktree = path.join(tmp, "second-worktree");
git(realRepo, "worktree", "add", "-q", "-b", "other", secondWorktree);

const cases = [
  // [name, cwd, target, expected]
  ["file inside the repository", repoA, path.join(repoA, "index.js"), "allow"],
  ["nested file inside the repository", repoA, path.join(repoA, "src/deep/x.js"), "allow"],
  ["cwd in a subdirectory of the repository", path.join(repoA, "src"), path.join(repoA, "README.md"), "allow"],
  ["sibling repository under the same parent", repoA, path.join(repoB, "index.js"), "ask"],
  ["worktree writing inside itself", worktree, path.join(worktree, "a.md"), "allow"],
  ["worktree writing into its primary checkout", worktree, path.join(repoA, "a.md"), "ask"],
  // A repository under a scratch path is still a repository: cloning into /tmp to test something
  // is normal, and the boundary has to hold there too. This is why the hook resolves the
  // repository before consulting the scratch allowlist — the reverse order would return "allowed"
  // for every path in such a clone, including a write into the sibling clone beside it.
  ["repository living under a scratch path", repoA, path.join(repoA, "index.js"), "allow"],
  ["sibling clone under a scratch path", repoA, path.join(repoB, "x.js"), "ask"],
  // A temporary location outside any checkout: correct to write whichever repository is in use.
  ["temp file outside any repository", repoA, "/tmp/roborepo-scratch-probe.log", "allow"],
  // No repository to be inside of: the hook has no basis for an opinion and must not invent one.
  ["session not in any repository", os.homedir(), path.join(os.homedir(), "notes.md"), "defer"],
];

// Reads span the repository FAMILY; writes stay bounded to the checkout in use. This asymmetry is
// the point of the feature: reading main from a worktree to compare against a branch is routine,
// while writing into main from a worktree is how one session clobbers another's in-flight work.
const familyCases = [
  // [name, cwd, target, tool, expected]
  ["read: worktree reading its primary checkout", realWorktree, path.join(realRepo, "README.md"), "Read", "allow"],
  ["read: worktree reading a sibling worktree", realWorktree, path.join(secondWorktree, "README.md"), "Read", "allow"],
  ["read: primary reading one of its worktrees", realRepo, path.join(realWorktree, "README.md"), "Read", "allow"],
  ["read: inside the worktree itself", realWorktree, path.join(realWorktree, "a.md"), "Read", "allow"],
  // The family is one project, not "any repository": an unrelated checkout is still outside.
  ["read: unrelated repository", realWorktree, path.join(repoB, "index.js"), "Read", "ask"],
  // Writes are unchanged by the family logic.
  ["write: worktree writing its primary checkout", realWorktree, path.join(realRepo, "README.md"), "Write", "ask"],
  ["write: worktree writing a sibling worktree", realWorktree, path.join(secondWorktree, "x.md"), "Write", "ask"],
  ["write: inside the worktree itself", realWorktree, path.join(realWorktree, "a.md"), "Write", "allow"],
  ["edit: worktree editing its primary checkout", realWorktree, path.join(realRepo, "README.md"), "Edit", "ask"],
];

try {
  for (const [name, cwd, target, expected] of cases) {
    const actual = decide(cwd, target);
    assert.equal(actual, expected, `${name}: expected ${expected}, got ${actual}`);
  }

  for (const [name, cwd, target, tool, expected] of familyCases) {
    const actual = decide(cwd, target, {}, tool);
    assert.equal(actual, expected, `${name}: expected ${expected}, got ${actual}`);
  }

  // Every temporaryLocations entry is allowed for Read, Write and Edit from any checkout; a sibling
  // of one still prompts. The fake HOME sits outside the temp dir, or the system-temp entry would
  // allow the "still asks" cases for the wrong reason; the hook resolves a path that does not exist
  // lexically, so nothing is created there. The space in "Application Support" is exercised.
  const fakeHome = path.join(path.parse(tmp).root, "roborepo-write-scope-no-such-dir", "fake home");
  assert.ok(!fs.existsSync(fakeHome), "the fake home must not exist on this machine");
  const homeEnv = { HOME: fakeHome };
  const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, "manifests/inventory/agent-permissions.json"), "utf8"));
  const claudeLocations = manifest.temporaryLocations
    .filter((location) => location.harnesses.includes("claude"))
    .flatMap((location) => location.paths)
    .map((folder) => (folder.startsWith("~/") ? path.join(fakeHome, folder.slice(2)) : folder));
  assert.ok(claudeLocations.includes(path.join(fakeHome, "Library/Application Support/Claude/side-session-notes")));
  assert.ok(claudeLocations.includes(path.join(fakeHome, ".roborepo/scratch")));
  for (const pattern of claudeLocations) {
    const folder = pattern.replaceAll("*", "roborepo-probe");
    for (const tool of ["Write", "Edit", "Read"]) {
      assert.equal(decide(repoA, path.join(folder, "s", "x.md"), homeEnv, tool), "allow", `${tool} in ${folder} should be allowed`);
    }
  }
  // The macOS per-user temp folder is listed for Codex only, so it asks here even when it is this
  // process's own TMPDIR, as it is for a hook Claude starts on macOS. An unlisted TMPDIR is temporary.
  const macTemp = "/private/var/folders/zz/roborepo-probe/T";
  for (const tool of ["Write", "Edit", "Read"]) {
    for (const env of [homeEnv, { ...homeEnv, TMPDIR: macTemp }]) {
      assert.equal(decide(repoA, path.join(macTemp, "x.md"), env, tool), "ask", `${tool} in the macOS per-user temp folder asks`);
    }
  }
  assert.equal(decide(repoA, "/roborepo-no-such-tmpdir/x.md", { ...homeEnv, TMPDIR: "/roborepo-no-such-tmpdir" }), "allow", "an unlisted TMPDIR is temporary");
  const appSupport = path.join(fakeHome, "Library", "Application Support", "Claude");
  for (const [name, target] of [
    ["a macOS per-user cache folder", "/private/var/folders/zz/roborepo-probe/C/x.md"],
    ["the per-user folder itself", "/private/var/folders/zz/roborepo-probe/x.md"],
    ["a sibling folder of the notes folder", path.join(appSupport, "other", "x.md")],
    ["a folder sharing only the notes folder's name prefix", path.join(appSupport, "side-session-notes-x", "x.md")],
    ["the app's support folder itself", path.join(appSupport, "config.json")],
  ]) {
    assert.equal(decide(repoA, target, homeEnv), "ask", `${name} must still ask`);
  }

  // A temporaryLocations entry that names the home folder, a folder holding it, or `/` is ignored:
  // it would make every file under the home folder writable without a prompt. The other entries
  // keep working.
  // So is an entry that would cover a harness home or ~/.ssh (`~/*` covers every folder in the
  // home folder), or that sits inside ~/.ssh, ~/.claude or ~/.codex.
  for (const entry of ["~/", "~", "/", "~/..", path.dirname(fakeHome), "/*/*", "~/*", "~/.ssh", "~/.claude", "~/.codex/hooks", "~/.roborepo", "~/.roborepo/*", "~/.roborepo/hook-snapshot"]) {
    const fixtureState = seedHookSnapshot(fs.mkdtempSync(path.join(tmp, "temp-manifest-")), {
      manifest: { ...manifest, temporaryLocations: [{ id: "fixture", harnesses: ["claude"], paths: [entry, "~/fixture-scratch"] }] },
    });
    const env = { ...homeEnv, ROBOREPO_STATE_ROOT: fixtureState };
    for (const target of [".zshrc", ".ssh/authorized_keys", "notes/x.md"]) {
      assert.equal(decide(repoA, path.join(fakeHome, target), env), "ask", `temporaryLocations entry ${entry} must not allow ~/${target}`);
    }
    for (const target of [".claude/settings.json", ".codex/hooks/x.mjs", ".roborepo/hook-snapshot/manifests/inventory/agent-permissions.json", ".roborepo/command-overrides.json"]) {
      assert.notEqual(decide(repoA, path.join(fakeHome, target), env), "allow", `temporaryLocations entry ${entry} must not allow ~/${target}`);
    }
    assert.equal(decide(repoA, path.join(fakeHome, "fixture-scratch", "x.md"), env), "allow", `a real temporary folder beside ${entry} still counts`);
    // Inside a real temporary folder, the files that decide what an agent may do still defer.
    for (const target of [".git/config", ".mcp.json", ".claude/settings.json"]) {
      assert.equal(decide(repoA, path.join(fakeHome, "fixture-scratch", target), env), "defer", `${target} in a temporary folder defers`);
    }
  }

  // A `.git` in the home folder does not turn the home folder into the project: nothing under it is
  // approved as "inside the current repository". A checkout below it is still its own project.
  const gitHome = path.join(tmp, "git-home");
  const homeProject = path.join(gitHome, "project");
  fs.mkdirSync(path.join(gitHome, ".git"), { recursive: true });
  fs.mkdirSync(path.join(gitHome, "notes"), { recursive: true });
  fs.mkdirSync(path.join(homeProject, ".git"), { recursive: true });
  // No temp-folder allow either: these fixtures sit under the system temp folder.
  const gitHomeEnv = { HOME: gitHome, TMPDIR: path.join(gitHome, "no-such-tmp") };
  for (const target of [".claude/settings.json", ".zshrc", ".ssh/authorized_keys", "notes/x.md"]) {
    for (const cwd of [gitHome, path.join(gitHome, "notes")]) {
      assert.notEqual(decide(cwd, path.join(gitHome, target), gitHomeEnv), "allow", `a home-folder repository must not allow ~/${target}`);
    }
  }
  assert.equal(decide(homeProject, path.join(homeProject, "src/x.js"), gitHomeEnv), "allow", "a checkout below a home-folder repository is still a project");
  assert.notEqual(decide(homeProject, path.join(gitHome, ".zshrc"), gitHomeEnv), "allow", "and the home folder stays outside it");

  // Inside the checkout, a write to Git's own folder, Claude's project settings, or MCP server
  // definitions is left to the harness's own rules; so is one under a harness home or ~/.ssh when
  // the checkout lives there. Reads and ordinary source files keep the allow.
  // The spellings differ only in case, which a case-insensitive volume (the macOS default) ignores.
  for (const target of [".git/config", ".git/hooks/pre-commit", ".claude/settings.json", ".claude/settings.local.json", ".mcp.json", "packages/a/.mcp.json",
    ".GIT/config", ".Git/hooks/pre-push", ".claude/SETTINGS.json", ".CLAUDE/settings.local.json", ".MCP.json"]) {
    for (const tool of ["Write", "Edit"]) {
      assert.equal(decide(repoA, path.join(repoA, target), {}, tool), "defer", `${tool} to ${target} inside the checkout defers`);
    }
  }
  assert.equal(decide(repoA, path.join(repoA, ".git/config"), {}, "Read"), "allow", "reading .git/config inside the checkout is allowed");
  // A link whose target does not exist yet is judged by where a write through it would land.
  fs.symlinkSync(path.join(repoA, ".claude", "settings.local.json"), path.join(repoA, "link-to-settings"));
  fs.symlinkSync(path.join(repoB, "not-there-yet.txt"), path.join(repoA, "link-to-sibling"));
  fs.symlinkSync("src/not-there-yet.js", path.join(repoA, "link-inside"));
  assert.equal(decide(repoA, path.join(repoA, "link-to-settings")), "defer", "a dangling link to Claude's settings defers");
  assert.equal(decide(repoA, path.join(repoA, "link-to-sibling")), "ask", "a dangling link into another checkout asks");
  assert.equal(decide(repoA, path.join(repoA, "link-inside")), "allow", "a dangling link that stays in the checkout is an ordinary file");
  // The OS follows a link before a later `..`, so `<repo>/link/../x` with `link` pointing into
  // another checkout writes beside the link's target. Built as strings: path.join would drop the pair.
  fs.mkdirSync(path.join(repoB, "deep"), { recursive: true });
  fs.symlinkSync(path.join(repoB, "deep"), path.join(repoA, "link-to-sibling-folder"));
  assert.equal(decide(repoA, `${repoA}${path.sep}link-to-sibling-folder${path.sep}..${path.sep}x.txt`), "ask", "`..` after a link into another checkout is judged where the write lands");
  assert.equal(decide(repoA, `${repoA}${path.sep}src${path.sep}..${path.sep}x.txt`), "allow", "`..` that stays in the checkout is still inside it");
  // The other reading: Claude's Write drops `deep/..` as text, so a link deeper into the checkout
  // must not let `..` climb past it into a sibling checkout.
  fs.mkdirSync(path.join(repoA, "a", "b", "c"), { recursive: true });
  fs.symlinkSync(path.join(repoA, "a", "b", "c"), path.join(repoA, "deep"));
  assert.equal(decide(repoA, `${repoA}${path.sep}deep${path.sep}..${path.sep}..${path.sep}${path.basename(repoB)}${path.sep}x.txt`), "ask", "`..` read as text past a link into another checkout asks");
  // A `..` inside a link's own text is applied after the link before it, as the OS does.
  fs.symlinkSync(`link-to-sibling-folder${path.sep}..`, path.join(repoA, "link-text-escape"));
  assert.equal(decide(repoA, path.join(repoA, "link-text-escape", "f.txt")), "ask", "a link whose text climbs out through another link is judged where it lands");
  if (process.platform !== "win32") {
    // A backslash is a file-name character here, so this names one file inside the other checkout.
    const backslashName = path.join(repoB, `x\\..\\..\\${path.basename(repoA)}\\f.txt`);
    assert.equal(decide(repoA, backslashName), "ask", "a backslash in a name inside another checkout is not a separator");
  }
  for (const target of [".github/workflows/ci.yml", ".claude/skills/x/SKILL.md", "src/settings.json", ".gitignore"]) {
    assert.equal(decide(repoA, path.join(repoA, target)), "allow", `${target} inside the checkout is an ordinary file`);
  }
  for (const folder of [".claude", ".codex", ".roborepo", ".ssh"]) {
    const checkout = path.join(gitHome, folder, "checkout");
    fs.mkdirSync(path.join(checkout, ".git"), { recursive: true });
    assert.equal(decide(checkout, path.join(checkout, "x.md"), gitHomeEnv), "defer", `a checkout under ~/${folder} defers`);
  }

  // The allow follows the tool's gate and scope: switching either off hands the call back to the
  // static rules instead of approving it here.
  const gateState = seedHookSnapshot(path.join(tmp, "gate-state"));
  const notesFile = path.join(appSupport, "side-session-notes", "s", "x.md");
  for (const [id, tool] of [["write-files", "Write"], ["write-scope", "Edit"], ["read-files", "Read"], ["read-scope", "Read"]]) {
    fs.writeFileSync(path.join(gateState, "command-overrides.json"), JSON.stringify({ behaviors: { [id]: "ask" } }));
    assert.equal(decide(repoA, notesFile, { ...homeEnv, ROBOREPO_STATE_ROOT: gateState }, tool), "defer", `${id} set to ask must stop the allow`);
  }

  // A link inside a temporary location is judged by where it points. Links need real files, which
  // here can only live under the temp dir, so the link points at another checkout: that is never a
  // temporary location, even under /tmp.
  const realHome = path.join(tmp, "real home");
  const realNotes = path.join(realHome, "Library", "Application Support", "Claude", "side-session-notes");
  fs.mkdirSync(realNotes, { recursive: true });
  fs.symlinkSync(repoB, path.join(realNotes, "escape"));
  assert.equal(decide(repoA, path.join(realNotes, "s", "x.md"), { HOME: realHome }), "allow");
  assert.equal(
    decide(repoA, path.join(realNotes, "escape", "x.md"), { HOME: realHome }),
    "ask",
    "a link out of a temporary location into another checkout must not carry the allowance",
  );

  // An absent tool_name must fall back to the narrower WRITE zone. Widening on missing input would
  // hand out family-scoped access on exactly the malformed payloads the hook cannot interpret.
  const noToolName = spawnSync(process.execPath, [hook], {
    input: JSON.stringify({ cwd: realWorktree, tool_input: { file_path: path.join(realRepo, "README.md") } }),
    encoding: "utf8",
    env: { ...process.env, ROBOREPO_STATE_ROOT: defaultState },
  });
  assert.equal(
    JSON.parse(noToolName.stdout).hookSpecificOutput.permissionDecision,
    "ask",
    "missing tool_name must use the write boundary, not the wider read family",
  );

  // The platform/provider seam: the outside-the-repo decision belongs to the manifest behavior
  // `repo-write-boundary`, layered with personal overrides, and this hook only enforces whatever it
  // is handed. A hook that hardcoded its own bucket would make the portal's control a lie.
  //
  // The target has to be outside the repository AND outside scratch space to reach this path, so
  // it uses a home-relative path that is never written — only classified.
  const outsideEverything = path.join(os.homedir(), "roborepo-write-scope-probe.txt");
  const stateDir = seedHookSnapshot(path.join(tmp, "state"));
  const setOverride = (bucket) =>
    fs.writeFileSync(
      path.join(stateDir, "command-overrides.json"),
      JSON.stringify({ behaviors: { "repo-write-boundary": bucket }, commands: {} }),
    );

  assert.equal(
    decide(repoA, outsideEverything),
    "ask",
    "outside-repo write should use the manifest's default bucket for repo-write-boundary",
  );

  setOverride("deny");
  assert.equal(
    decide(repoA, outsideEverything, { ROBOREPO_STATE_ROOT: stateDir }),
    "deny",
    "a personal override on repo-write-boundary should change the outside-repo decision",
  );

  // "allow" means the boundary is switched off. The hook must then say nothing rather than emit an
  // allow, which would out-rank the static rules it is meant to defer to.
  setOverride("allow");
  assert.equal(
    decide(repoA, outsideEverything, { ROBOREPO_STATE_ROOT: stateDir }),
    "defer",
    "setting repo-write-boundary to allow should disable the hook's decision entirely",
  );

  // The snapshot under the state root is the hook's only route to the manifest, for an installed
  // copy and for the source file alike. A recorded app root or install state names a checkout an
  // agent may be editing, and REPO_ROOT is whatever the environment says, so none of them counts.
  const installedHook = path.join(tmp, "installed-home", ".claude", "hooks", "provider", "repo-write-scope.mjs");
  fs.mkdirSync(path.dirname(installedHook), { recursive: true });
  fs.copyFileSync(hook, installedHook);
  const packageState = path.join(tmp, "package-state");
  fs.mkdirSync(packageState, { recursive: true });
  const decideInstalled = () => {
    const result = spawnSync(process.execPath, [installedHook], {
      input: JSON.stringify({ cwd: repoA, tool_name: "Write", tool_input: { file_path: outsideEverything } }),
      encoding: "utf8",
      env: { ...process.env, REPO_ROOT: repoRoot, ROBOREPO_STATE_ROOT: packageState },
    });
    if (!result.stdout.trim()) return "defer";
    return JSON.parse(result.stdout).hookSpecificOutput.permissionDecision;
  };
  // Without the safeguards folder beside it, the entry cannot decide, and asks rather than going quiet.
  assert.equal(decideInstalled(), "ask", "a copied hook without its safeguards folder fails closed");
  fs.cpSync(path.join(repoRoot, "globals/system/safeguards"), path.join(tmp, "installed-home", ".claude", "safeguards"), { recursive: true });
  fs.writeFileSync(path.join(packageState, "app-root.json"), JSON.stringify({ appRoot: repoRoot }));
  fs.writeFileSync(path.join(packageState, "install-state.json"), JSON.stringify({ repo: repoRoot }));
  assert.equal(decideInstalled(), "defer", "with no snapshot the hook has no manifest and defers, whatever else names the checkout");
  assert.equal(decide(repoA, outsideEverything, { REPO_ROOT: repoRoot, ROBOREPO_STATE_ROOT: packageState }), "defer", "the source file does not read the checkout it sits in either");
  seedHookSnapshot(packageState);
  assert.equal(decideInstalled(), "ask", "a copied hook finds the manifest in the snapshot");

  // Malformed input must never block a write. A hook that cannot parse its input has no basis for
  // a decision, and failing closed here would break writing on an unanticipated payload shape.
  for (const payload of ["not json", "", "{}", '{"tool_input":{}}']) {
    const result = spawnSync(process.execPath, [hook], { input: payload, encoding: "utf8" });
    assert.equal(result.status, 0, `hook exited ${result.status} on ${JSON.stringify(payload)}`);
    assert.equal(result.stdout.trim(), "", `hook decided on malformed input ${JSON.stringify(payload)}`);
  }

  // The hook runs on every Write and Edit, so its cost is paid constantly — and that cost is
  // dominated by Node process startup (~290ms measured bare), not by anything this hook computes.
  // Resolving the root by walking for `.git` in-process is ~0.09ms, against ~155ms to spawn
  // `git rev-parse`; the walk is why the hook's own share is negligible.
  //
  // The bound here is a regression guard on the hook's own work, not a latency budget for the
  // feature. It catches a change that starts spawning subprocesses or scanning a tree; it cannot
  // catch the startup cost, which is inherent to command hooks and shared with every other one.
  const started = Date.now();
  for (let i = 0; i < 20; i++) decide(repoA, path.join(repoA, "index.js"));
  const perCall = (Date.now() - started) / 20;
  assert.ok(
    perCall < 900,
    `hook averaged ${perCall.toFixed(0)}ms per call including node startup — investigate whether `
      + "the hook itself started doing expensive work",
  );

  console.log("repo-write-scope-check passed");
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
