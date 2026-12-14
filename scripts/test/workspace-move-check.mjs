#!/usr/bin/env node
// Moving the workspace (workspace-move.mjs), each case in a child process with its own HOME and
// state root, since the workspace location is read once per process:
// - never chosen: origin "default";
// - an empty or new folder takes the workspace as is; one with other things in it gets a
//   roborepo-workspace folder; the old folder is left as it was;
// - the moved-to location is live in the same process (the portal never restarts);
// - a folder that already is a workspace is adopted, unless the current one holds the user's
//   files; the current workspace, a relative path, a file, and ROBOREPO_WORKSPACE_ROOT are refused;
// - a folder inside the current workspace, or one that holds it, is fine while the current one is
//   empty, which is then cleared of its scaffold; once it holds the user's files, both are refused;
// - a folder of skills (at its top or in `packages`) becomes the workspace in place, its skills
//   used where they are, unless the current one holds the user's files or the folder is already
//   added as a folder source;
// - links in a copied workspace keep their targets, also one written through the real path of a
//   symlinked parent; a symlinked alias of the current workspace is
//   refused as it; a failed cleanup of the old empty workspace still leaves the move done.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const moveModule = path.join(here, "..", "cli", "workspace-move.mjs");
const rootsModule = path.join(here, "..", "cli", "roots.mjs");

// Runs `body` (an async function's source, given `m` and `roots`) in a fresh process; returns its
// JSON result, or { error, code } when it threw a WorkspaceMoveError.
function run(home, body, env = {}) {
  const script = `
    const m = await import(${JSON.stringify(moveModule)});
    const roots = await import(${JSON.stringify(rootsModule)});
    try {
      const out = await (${body})(m, roots);
      process.stdout.write(JSON.stringify(out ?? null));
    } catch (error) {
      if (!(error instanceof m.WorkspaceMoveError)) throw error;
      process.stdout.write(JSON.stringify({ error: error.message, code: error.code }));
    }`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    env: { ...process.env, HOME: home, ROBOREPO_STATE_ROOT: path.join(home, ".roborepo"), ROBOREPO_WORKSPACE_ROOT: "", ...env },
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-workspace-move-")));
try {
  const home = path.join(tmp, "home");
  fs.mkdirSync(path.join(home, "Dropbox", "Photos"), { recursive: true });
  fs.mkdirSync(path.join(home, "empty"), { recursive: true });
  const defaultRoot = path.join(home, ".roborepo", "workspace");

  // Never chosen, and nothing of the user's yet.
  const fresh = run(home, "async (m) => m.workspaceInfo()");
  assert.deepEqual(fresh, { root: defaultRoot, display: "~/.roborepo/workspace", origin: "default", userFiles: 0 });

  // Refusals, before anything moves.
  assert.equal(run(home, "async (m) => m.planWorkspaceMove('relative/folder')").code, "usage");
  fs.writeFileSync(path.join(home, "a-file"), "x");
  assert.equal(run(home, "async (m) => m.planWorkspaceMove('~/a-file')").code, "usage");
  // Nothing of the user's yet, so a folder inside the current workspace is fine.
  assert.equal(run(home, `async (m) => m.planWorkspaceMove(${JSON.stringify(path.join(defaultRoot, "inner"))})`).mode, "copy");
  assert.match(run(home, "async (m) => m.planWorkspaceMove('~/empty')", { ROBOREPO_WORKSPACE_ROOT: path.join(tmp, "pinned") }).error, /ROBOREPO_WORKSPACE_ROOT/);

  // A folder holding other things gets its own roborepo-workspace folder; an empty one is used as is.
  assert.deepEqual(run(home, "async (m) => m.planWorkspaceMove('~/Dropbox')"), { destination: path.join(home, "Dropbox", "roborepo-workspace"), display: "~/Dropbox/roborepo-workspace", mode: "copy" });
  assert.equal(run(home, "async (m) => m.planWorkspaceMove('~/empty')").destination, path.join(home, "empty"));

  // The user's skill moves with the workspace; the old folder keeps its copy; the same process sees
  // the new location through the live bindings.
  fs.mkdirSync(path.join(defaultRoot, "packages", "mine", "skills", "mine"), { recursive: true });
  fs.writeFileSync(path.join(defaultRoot, "workspace.json"), "{}\n");
  fs.writeFileSync(path.join(defaultRoot, "packages", "mine", "skills", "mine", "SKILL.md"), "# mine\n");
  const moved = run(home, `async (m, roots) => {
    const result = m.moveWorkspace('~/Dropbox');
    return { result, live: roots.workspacePackagesDir, info: m.workspaceInfo() };
  }`);
  const destination = path.join(home, "Dropbox", "roborepo-workspace");
  assert.equal(moved.result.mode, "copy");
  assert.equal(moved.result.fromDisplay, "~/.roborepo/workspace");
  assert.equal(moved.result.kept, true, "the old folder held the user's skill, so it is kept");
  assert.equal(moved.live, path.join(destination, "packages"));
  assert.deepEqual({ origin: moved.info.origin, userFiles: moved.info.userFiles }, { origin: "chosen", userFiles: 1 });
  assert.ok(fs.existsSync(path.join(destination, "packages", "mine", "skills", "mine", "SKILL.md")), "the skill was copied");
  assert.ok(fs.existsSync(path.join(defaultRoot, "packages", "mine", "skills", "mine", "SKILL.md")), "the old folder is untouched");
  assert.ok(fs.existsSync(path.join(home, "Dropbox", "Photos")), "the picked folder's own files are untouched");
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, ".roborepo", "workspace-root.json"), "utf8")), { workspaceRoot: destination });

  // A new process reads the pointer; moving onto where it already is, is refused.
  assert.equal(run(home, "async (m) => m.workspaceInfo().root"), destination);
  assert.match(run(home, "async (m) => m.planWorkspaceMove('~/Dropbox')").error, /already your workspace/);
  // Now it holds the user's skill, so a folder inside it is refused.
  assert.match(run(home, `async (m) => m.planWorkspaceMove(${JSON.stringify(path.join(destination, "inner"))})`).error, /is inside your current workspace, which holds 1 file of your own/);

  // Adopting an existing workspace is refused while the current one holds the user's files ...
  assert.match(run(home, `async (m) => m.planWorkspaceMove(${JSON.stringify(defaultRoot)})`).error, /can't merge two workspaces/);
  // ... and allowed from an empty one, using that workspace as it is.
  const other = path.join(tmp, "home2");
  fs.mkdirSync(other, { recursive: true });
  const adopted = run(other, `async (m) => m.moveWorkspace(${JSON.stringify(destination)})`);
  assert.equal(adopted.mode, "adopt");
  assert.equal(run(other, "async (m) => m.workspaceInfo().userFiles"), 1);

  // A folder of skills becomes the workspace in place: its skills stay where they are, top-level
  // ones included, and RoboRepo's own files go beside them.
  const skillsHome = path.join(tmp, "home4");
  const team = path.join(skillsHome, "team-skills");
  fs.mkdirSync(path.join(team, "review", "skills", "review"), { recursive: true });
  fs.writeFileSync(path.join(team, "review", "package.config.json"), "{}\n");
  fs.writeFileSync(path.join(team, "README.md"), "team\n");
  assert.deepEqual(run(skillsHome, "async (m) => m.planWorkspaceMove('~/team-skills')"), { destination: team, display: "~/team-skills", mode: "use", skills: 1, packages: "." });
  const used = run(skillsHome, `async (m, roots) => ({ result: m.moveWorkspace('~/team-skills'), live: roots.workspacePackagesDir })`);
  assert.equal(used.result.mode, "use");
  assert.equal(used.live, team);
  assert.equal(run(skillsHome, "async (m, roots) => roots.workspacePackagesDir"), team, "a new process keeps the skills where they are");
  assert.equal(JSON.parse(fs.readFileSync(path.join(team, "workspace.json"), "utf8")).directories.packages, ".");
  assert.ok(fs.existsSync(path.join(team, "review", "package.config.json")) && fs.existsSync(path.join(team, "README.md")), "the folder's own files stay");
  // Skills kept in a packages folder are found there too.
  const nestedHome = path.join(tmp, "home5");
  fs.mkdirSync(path.join(nestedHome, "kit", "packages", "one"), { recursive: true });
  fs.writeFileSync(path.join(nestedHome, "kit", "packages", "one", "package.config.json"), "{}\n");
  assert.equal(run(nestedHome, "async (m) => m.planWorkspaceMove('~/kit')").packages, "packages");
  // Refused while the current workspace holds the user's files (home has its moved skill) ...
  assert.match(run(home, `async (m) => m.planWorkspaceMove(${JSON.stringify(path.join(nestedHome, "kit"))})`).error, /already holds skills.*can't merge/);
  // ... and while the folder is already added as a folder source.
  const sources = path.join(nestedHome, ".roborepo", "package-sources.json");
  fs.mkdirSync(path.dirname(sources), { recursive: true });
  fs.writeFileSync(sources, JSON.stringify({ schemaVersion: 1, sources: [{ id: "kit", type: "path", path: path.join(nestedHome, "kit", "packages"), trust: "local", enabled: true }] }));
  assert.match(run(nestedHome, "async (m) => m.planWorkspaceMove('~/kit')").error, /already added as the folder kit/);

  // A workspace inside the picked one: an empty one gives way to the folder that holds it, and its
  // scaffold is cleared so it is not left inside the new workspace; one with the user's files stays.
  const holdHome = path.join(tmp, "home6");
  const outer = path.join(holdHome, "team");
  const inner = path.join(outer, "skills");
  fs.mkdirSync(outer, { recursive: true });
  fs.writeFileSync(path.join(outer, "workspace.json"), JSON.stringify({ schemaVersion: 1, kind: "managed-workspace", directories: { packages: "." } }));
  run(holdHome, `async (m) => m.moveWorkspace(${JSON.stringify(inner)})`);
  // Finder's .DS_Store files are not the user's: the empty workspace still gives way.
  fs.writeFileSync(path.join(inner, ".DS_Store"), "");
  fs.writeFileSync(path.join(inner, "packages", ".DS_Store"), "");
  assert.equal(run(holdHome, "async (m) => m.workspaceInfo().userFiles"), 0);
  const gaveWay = run(holdHome, "async (m) => m.moveWorkspace('~/team')");
  assert.equal(gaveWay.mode, "adopt");
  assert.equal(gaveWay.kept, false, "the empty old workspace was cleared, not kept");
  // The folder itself stays, so its own .DS_Store does too; the scaffold and its folders are gone.
  assert.deepEqual(fs.readdirSync(inner).filter((name) => name !== ".DS_Store"), [], "the empty workspace's scaffold is cleared");
  assert.equal(run(holdHome, "async (m) => m.workspaceInfo().userFiles"), 0);
  run(holdHome, `async (m) => m.moveWorkspace(${JSON.stringify(path.join(holdHome, "elsewhere"))})`);
  fs.mkdirSync(path.join(holdHome, "elsewhere", "skills", "mine"), { recursive: true });
  fs.writeFileSync(path.join(holdHome, "elsewhere", "skills", "mine", "SKILL.md"), "# mine\n");
  fs.renameSync(path.join(holdHome, "elsewhere"), path.join(outer, "kept"));
  fs.writeFileSync(path.join(holdHome, ".roborepo", "workspace-root.json"), JSON.stringify({ workspaceRoot: path.join(outer, "kept") }));
  // Leaving ~/team, which held nothing of the user's, cleared its workspace.json; make it one again.
  assert.ok(!fs.existsSync(path.join(outer, "workspace.json")), "the empty workspace left behind is cleared");
  fs.writeFileSync(path.join(outer, "workspace.json"), "{}\n");
  assert.match(run(holdHome, "async (m) => m.planWorkspaceMove('~/team')").error, /Your current workspace is inside ~\/team, which holds 1 file of your own/);

  // Links in a copied workspace: one to a file inside it, relative or absolute, points inside the
  // copy, so deleting the old folder does not break it; one to something outside keeps its target.
  const linkHome = path.join(tmp, "home7");
  const linkRoot = path.join(linkHome, ".roborepo", "workspace");
  const linkSkill = path.join(linkRoot, "packages", "mine");
  fs.mkdirSync(linkSkill, { recursive: true });
  fs.writeFileSync(path.join(linkRoot, "workspace.json"), "{}\n");
  fs.writeFileSync(path.join(linkSkill, "SKILL.md"), "# mine\n");
  fs.writeFileSync(path.join(linkHome, "shared.md"), "shared\n");
  fs.symlinkSync("SKILL.md", path.join(linkSkill, "inside.md"));
  fs.symlinkSync(path.join("..", "..", "..", "..", "shared.md"), path.join(linkSkill, "outside.md"));
  fs.symlinkSync(path.join(linkSkill, "SKILL.md"), path.join(linkSkill, "absolute-inside.md"));
  fs.symlinkSync(path.join(linkHome, "shared.md"), path.join(linkSkill, "absolute-outside.md"));
  run(linkHome, "async (m) => m.moveWorkspace('~/moved')");
  const movedSkill = path.join(linkHome, "moved", "packages", "mine");
  assert.equal(fs.readlinkSync(path.join(movedSkill, "inside.md")), "SKILL.md", "a link inside the workspace stays relative");
  assert.equal(fs.readlinkSync(path.join(movedSkill, "outside.md")), path.join(linkHome, "shared.md"), "a link outside keeps its target");
  assert.equal(fs.readFileSync(path.join(movedSkill, "outside.md"), "utf8"), "shared\n");
  assert.equal(fs.readlinkSync(path.join(movedSkill, "absolute-inside.md")), path.join(movedSkill, "SKILL.md"), "an absolute link inside the workspace points inside the copy");
  assert.equal(fs.readlinkSync(path.join(movedSkill, "absolute-outside.md")), path.join(linkHome, "shared.md"), "an absolute link outside keeps its target");

  // The workspace reached through a symlinked parent (as macOS /var is /private/var), with an
  // absolute link written through the real path: that link is inside the workspace too, so it
  // points inside the copy. `tmp` is already resolved, so only this case sees two spellings.
  const realLinkHome = path.join(tmp, "home7-real");
  const aliasedLinkHome = path.join(tmp, "home7-alias");
  const realLinkSkill = path.join(realLinkHome, ".roborepo", "workspace", "packages", "mine");
  fs.mkdirSync(realLinkSkill, { recursive: true });
  fs.writeFileSync(path.join(realLinkHome, ".roborepo", "workspace", "workspace.json"), "{}\n");
  fs.writeFileSync(path.join(realLinkSkill, "SKILL.md"), "# mine\n");
  fs.symlinkSync(path.join(realLinkSkill, "SKILL.md"), path.join(realLinkSkill, "real-path-inside.md"));
  fs.symlinkSync(realLinkHome, aliasedLinkHome);
  run(aliasedLinkHome, "async (m) => m.moveWorkspace('~/moved')");
  const aliasedMovedSkill = path.join(aliasedLinkHome, "moved", "packages", "mine");
  assert.equal(fs.readlinkSync(path.join(aliasedMovedSkill, "real-path-inside.md")), path.join(aliasedMovedSkill, "SKILL.md"), "an absolute link through the real path points inside the copy");

  // A symlinked alias of the current workspace is that workspace, even when it is empty.
  const aliasHome = path.join(tmp, "home8");
  const aliasRoot = path.join(aliasHome, ".roborepo", "workspace");
  fs.mkdirSync(aliasRoot, { recursive: true });
  fs.writeFileSync(path.join(aliasRoot, "workspace.json"), "{}\n");
  fs.symlinkSync(aliasRoot, path.join(aliasHome, "alias"));
  assert.match(run(aliasHome, "async (m) => m.planWorkspaceMove('~/alias')").error, /already your workspace/);
  assert.ok(fs.existsSync(path.join(aliasRoot, "workspace.json")));

  // Clearing the empty old workspace can fail after the move is done: the move still stands and
  // says so, so the caller re-applies the new one.
  const lockedHome = path.join(tmp, "home9");
  const lockedRoot = path.join(lockedHome, ".roborepo", "workspace");
  fs.mkdirSync(lockedRoot, { recursive: true });
  fs.writeFileSync(path.join(lockedRoot, "workspace.json"), "{}\n");
  fs.chmodSync(lockedRoot, 0o555);
  try {
    const lockedMove = run(lockedHome, "async (m) => m.moveWorkspace('~/next')");
    assert.equal(lockedMove.mode, "copy");
    assert.match(lockedMove.cleanupError, /EACCES|permission/i);
    assert.equal(run(lockedHome, "async (m) => m.workspaceInfo().root"), path.join(lockedHome, "next"));
  } finally {
    fs.chmodSync(lockedRoot, 0o755);
  }
  // The CLI says the move is done and names what it could not remove.
  const lockedCliHome = path.join(tmp, "home10");
  const lockedCliRoot = path.join(lockedCliHome, ".roborepo", "workspace");
  fs.mkdirSync(lockedCliRoot, { recursive: true });
  fs.writeFileSync(path.join(lockedCliRoot, "workspace.json"), "{}\n");
  fs.chmodSync(lockedCliRoot, 0o555);
  try {
    const cliMove = spawnSync(process.execPath, [path.join(here, "..", "cli", "main.mjs"), "workspace", "move", "~/next"], {
      env: { ...process.env, HOME: lockedCliHome, ROBOREPO_STATE_ROOT: path.join(lockedCliHome, ".roborepo"), ROBOREPO_WORKSPACE_ROOT: "" },
      encoding: "utf8",
    });
    assert.equal(cliMove.status, 0, cliMove.stderr);
    assert.match(cliMove.stdout, /workspace: now in ~\/next/);
    assert.match(cliMove.stdout, /The old folder ~\/\.roborepo\/workspace held none of your files, but RoboRepo could not remove what it had made there: .*(EACCES|permission)/i);
  } finally {
    fs.chmodSync(lockedCliRoot, 0o755);
  }

  // A packages folder named with two leading dots is still inside the workspace; `..` leaves it.
  const dotsRoot = path.join(tmp, "dots");
  fs.mkdirSync(dotsRoot, { recursive: true });
  const packagesFolder = (value) => {
    fs.writeFileSync(path.join(dotsRoot, "workspace.json"), JSON.stringify({ directories: { packages: value } }));
    return run(home, `async (m, roots) => roots.workspacePackagesFolder(${JSON.stringify(dotsRoot)})`);
  };
  assert.equal(packagesFolder("..local"), "..local");
  assert.equal(packagesFolder("../outside"), "packages");

  // A long-running process (the portal) follows a move another process wrote to the pointer.
  const refreshHome = path.join(tmp, "refresh-home");
  const elsewhere = path.join(tmp, "elsewhere");
  fs.mkdirSync(path.join(refreshHome, ".roborepo"), { recursive: true });
  const followed = run(refreshHome, `async (m, roots) => {
    const before = roots.workspaceRoot;
    (await import("node:fs")).writeFileSync(${JSON.stringify(path.join(refreshHome, ".roborepo", "workspace-root.json"))}, JSON.stringify({ workspaceRoot: ${JSON.stringify(elsewhere)} }));
    roots.refreshWorkspaceRoot();
    const after = roots.workspaceRoot;
    // A half-written pointer keeps the root it had rather than falling back to the default.
    (await import("node:fs")).writeFileSync(${JSON.stringify(path.join(refreshHome, ".roborepo", "workspace-root.json"))}, "");
    roots.refreshWorkspaceRoot();
    return { before, after, skills: roots.workspaceSkillsDir, unreadable: roots.workspaceRoot };
  }`);
  assert.deepEqual(followed, { before: path.join(refreshHome, ".roborepo", "workspace"), after: elsewhere, skills: path.join(elsewhere, "skills"), unreadable: elsewhere });
  console.log("workspace-move-check: ok");
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
