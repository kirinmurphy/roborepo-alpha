#!/usr/bin/env node
// Harness skill links must always point at a skill that exists. Pins three guarantees:
//   1. No writer links a harness skills folder into a temporary state root while HOME is real.
//   2. Installing a skill replaces a dangling symlink at that skill's name (the heal), while a
//      user's working symlink of the same name is left alone.
//   3. doctor --installed, findOrphanSkillLinks, and skill prune-orphans count the same links.
// Every case runs in child processes with a throwaway HOME; nothing touches the real harness homes.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { hostHarnessIsolationEnv } from "./portal-ui/host-harness-isolation.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const configMutate = path.join(repoRoot, "scripts", "cli", "config-mutate.mjs");
const pruneOrphans = path.join(repoRoot, "scripts", "cli", "skill-prune-orphans.mjs");
const workspaceResources = path.join(repoRoot, "scripts", "cli", "workspace-resources.mjs");
const cli = path.join(repoRoot, "scripts", "cli", "main.mjs");
const repairScript = path.join(repoRoot, "scripts", "install", "repair.sh");
const doctorScript = path.join(repoRoot, "scripts", "doctor.sh");
const syncGlobalScript = path.join(repoRoot, "scripts", "build", "link-global-skills.sh");

// A real, always-shipped skill, so its name is one RoboRepo knows.
const SKILL = "code-style";
const GUARD_MESSAGE = /refusing to write .*roborepo state is in a temporary directory/;

const tempRoots = [];

// The guard treats a HOME inside any temporary folder as isolated and stands down, so the
// "real HOME" stand-in lives under the checkout's gitignored .tmp/ folder instead. It must not be
// the developer's real HOME: if the regression returned, this test would write links there.
function makeRealLookingHome() {
  const parent = path.join(repoRoot, ".tmp");
  fs.mkdirSync(parent, { recursive: true });
  const home = fs.mkdtempSync(path.join(parent, "skill-link-home-"));
  tempRoots.push(home);
  return seedHarnessHomes(home);
}

function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

function seedHarnessHomes(home) {
  fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
  fs.mkdirSync(path.join(home, ".codex"), { recursive: true });
  return home;
}

// A real harness program would create its own home in the throwaway one when asked for its version.
const hostIsolation = hostHarnessIsolationEnv(makeTempDir("roborepo-skill-link-stubs-"));

function envFor(home, stateRoot, extra = {}) {
  return {
    ...process.env,
    ...hostIsolation,
    HOME: home,
    ROBOREPO_STATE_ROOT: stateRoot,
    ROBOREPO_WORKSPACE_ROOT: path.join(home, "workspace"),
    ROBOREPO_MODE: "development",
    ROBOREPO_NO_COLOR: "1",
    SKIP_MCP: "1",
    // doctor's branch protection check calls the Git host, which a sandboxed session cannot reach.
    ROBOREPO_SKIP_PROTECTION_CHECK: "1",
    ...extra,
  };
}

function runNode(args, env) {
  const result = spawnSync(process.execPath, args, { env, encoding: "utf8" });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

function runBash(args, env) {
  const result = spawnSync("bash", args, { env, encoding: "utf8" });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

function setSkill(env, id, enabled) {
  const expr = `import(${JSON.stringify(configMutate)}).then((m) => { const r = m.setSkillInstalled(${JSON.stringify(id)}, ${enabled}); console.log(r.message); process.exit(r.ok ? 0 : 1); }).catch((e) => { console.error(e.message); process.exit(1); })`;
  return runNode(["-e", expr], env);
}

function harnessSkillsDirs(home) {
  return [path.join(home, ".claude", "skills"), path.join(home, ".codex", "skills")];
}

function harnessEntries(home) {
  const entries = [];
  for (const dir of harnessSkillsDirs(home)) {
    let names = [];
    try {
      names = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) entries.push(path.join(dir, name));
  }
  return entries;
}

function isInside(child, parent) {
  const relative = path.relative(parent, child);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function linkTarget(link) {
  return path.resolve(path.dirname(link), fs.readlinkSync(link));
}

try {
  // --- 1. An isolated Node run writes no harness skill link ---
  {
    const home = makeRealLookingHome();
    const stateRoot = makeTempDir("roborepo-isolated-state-");
    const env = envFor(home, stateRoot);

    const enable = setSkill(env, SKILL, true);
    assert.notEqual(enable.status, 0, `setSkillInstalled refuses during an isolated run:\n${enable.output}`);
    assert.match(enable.output, GUARD_MESSAGE, "setSkillInstalled reports the guard's message");

    const wsSkill = path.join(home, "workspace", "skills", "my-isolated-skill");
    fs.mkdirSync(wsSkill, { recursive: true });
    fs.writeFileSync(path.join(wsSkill, "SKILL.md"), "---\nname: my-isolated-skill\ndescription: Test.\n---\n\nBody.\n");
    const workspace = runNode([workspaceResources], env);
    assert.notEqual(workspace.status, 0, `workspace apply refuses during an isolated run:\n${workspace.output}`);
    assert.match(workspace.output, GUARD_MESSAGE, "workspace apply reports the guard's message");

    // A managed link already in place is not removed by an isolated disable either.
    const managed = path.join(home, ".claude", "skills", SKILL);
    fs.mkdirSync(path.dirname(managed), { recursive: true });
    const isolatedCache = path.join(stateRoot, "skills", SKILL);
    fs.mkdirSync(isolatedCache, { recursive: true });
    fs.symlinkSync(isolatedCache, managed);
    const disable = setSkill(env, SKILL, false);
    assert.notEqual(disable.status, 0, `an isolated disable refuses:\n${disable.output}`);
    assert.match(disable.output, GUARD_MESSAGE, "an isolated disable reports the guard's message");
    assert.ok(fs.existsSync(isolatedCache), "a refused disable keeps the cache its link points at");

    // Nor does an isolated prune remove a dangling link at a RoboRepo skill name.
    const danglingKnown = path.join(home, ".claude", "skills", "case-study");
    fs.symlinkSync(path.join(home, "old-scratch", "skills", "case-study"), danglingKnown);
    const prune = runNode([cli, "skill", "prune-orphans", "--apply"], env);
    assert.notEqual(prune.status, 0, `an isolated prune refuses:\n${prune.output}`);
    assert.match(prune.output, GUARD_MESSAGE, "an isolated prune reports the guard's message");
    assert.ok(fs.lstatSync(danglingKnown).isSymbolicLink(), "an isolated prune leaves the link");
    fs.unlinkSync(danglingKnown);
    fs.unlinkSync(managed);

    for (const entry of harnessEntries(home)) {
      assert.ok(!fs.lstatSync(entry).isSymbolicLink() || isInside(linkTarget(entry), home), `no harness entry points outside HOME: ${entry}`);
    }
  }

  // --- 2. An isolated shell run writes no harness skill link ---
  {
    const home = makeRealLookingHome();
    const stateRoot = makeTempDir("roborepo-isolated-state-");
    const repair = runBash([repairScript], envFor(home, stateRoot));
    assert.notEqual(repair.status, 0, `repair.sh refuses during an isolated run:\n${repair.output}`);
    assert.match(repair.output, /refusing to write harness config/, "repair.sh reports the guard's message");
    const sync = runBash([syncGlobalScript], envFor(home, stateRoot));
    assert.notEqual(sync.status, 0, `skill sync-global refuses during an isolated run:\n${sync.output}`);
    assert.match(sync.output, /refusing to write harness config/, "skill sync-global reports the guard's message");
    assert.deepEqual(harnessEntries(home), [], "no shell writer created a harness skill entry");
  }

  // --- 3. A normal run keeps every link inside its own home ---
  {
    const home = seedHarnessHomes(makeTempDir("roborepo-skill-link-home-"));
    const stateRoot = path.join(home, ".roborepo");
    const enable = setSkill(envFor(home, stateRoot), SKILL, true);
    assert.equal(enable.status, 0, enable.output);
    const links = harnessEntries(home);
    assert.equal(links.length, 2, "both harnesses got a link");
    for (const link of links) {
      assert.ok(fs.lstatSync(link).isSymbolicLink(), `${link} is a link`);
      assert.ok(isInside(fs.realpathSync(link), fs.realpathSync(stateRoot)), `${link} resolves inside the state root`);
    }
  }

  // --- 4. Installing heals a dangling link at the skill's name ---
  {
    const home = seedHarnessHomes(makeTempDir("roborepo-skill-link-home-"));
    const stateRoot = path.join(home, ".roborepo");
    const link = path.join(home, ".claude", "skills", SKILL);
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(path.join(home, "old-scratch", "dev-state", "skills", SKILL), link);

    const enable = setSkill(envFor(home, stateRoot), SKILL, true);
    assert.equal(enable.status, 0, enable.output);
    assert.equal(fs.readlinkSync(link), path.join(stateRoot, "skills", SKILL), "the dangling link now points at the cache");
    assert.ok(fs.existsSync(path.join(link, "SKILL.md")), "the healed link resolves");
    assert.doesNotMatch(enable.output, new RegExp(`skip .*${link}`), "no skip line for the healed link");
  }

  // --- 5. A user's working link of the same name is kept ---
  {
    const home = seedHarnessHomes(makeTempDir("roborepo-skill-link-home-"));
    const stateRoot = path.join(home, ".roborepo");
    const userSkill = path.join(home, "my-skills", SKILL);
    fs.mkdirSync(userSkill, { recursive: true });
    fs.writeFileSync(path.join(userSkill, "SKILL.md"), "user's own\n");
    const link = path.join(home, ".claude", "skills", SKILL);
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(userSkill, link);

    const enable = setSkill(envFor(home, stateRoot), SKILL, true);
    assert.equal(enable.status, 0, enable.output);
    assert.equal(fs.readlinkSync(link), userSkill, "the user's working link is unchanged");
    assert.match(enable.output, /skip \(native skill\)/, "the kept link is reported as a native skill");
  }

  // --- 6. doctor, findOrphanSkillLinks, and prune-orphans agree; update's prune honors dry-run ---
  {
    const home = seedHarnessHomes(makeTempDir("roborepo-skill-link-home-"));
    const stateRoot = path.join(home, ".roborepo");
    const env = envFor(home, stateRoot);
    const skillsDir = path.join(home, ".claude", "skills");
    fs.mkdirSync(skillsDir, { recursive: true });
    const knownName = path.join(skillsDir, SKILL);
    const intoCache = path.join(skillsDir, "removed-from-roborepo");
    const userLink = path.join(skillsDir, "someone-elses-thing");
    fs.symlinkSync(path.join(home, "old-scratch", "skills", SKILL), knownName);
    fs.symlinkSync(path.join(stateRoot, "skills", "removed-from-roborepo"), intoCache);
    fs.symlinkSync(path.join(home, "nowhere", "thing"), userLink);
    const expected = [intoCache, knownName].sort();

    const findExpr = `import(${JSON.stringify(pruneOrphans)}).then((m) => console.log(JSON.stringify(m.findOrphanSkillLinks().map((o) => o.linkPath).sort())))`;
    const found = runNode(["-e", findExpr], env);
    assert.deepEqual(JSON.parse(found.output.trim()), expected, `findOrphanSkillLinks reports the two RoboRepo orphans:\n${found.output}`);

    const doctor = runBash([doctorScript, "--installed"], env);
    const doctorOrphans = [...doctor.output.matchAll(/^orphan: (\S+) -> /gm)].map((match) => match[1]).sort();
    assert.deepEqual(doctorOrphans, expected, `doctor --installed reports the same orphans:\n${doctor.output}`);

    const dryExpr = `import(${JSON.stringify(pruneOrphans)}).then((m) => m.removeOrphanSkillLinks({ dryRun: true }))`;
    const dry = runNode(["-e", dryExpr], env);
    assert.match(dry.output, /would remove/, `a dry run lists what it would remove:\n${dry.output}`);
    for (const link of expected) assert.ok(fs.lstatSync(link).isSymbolicLink(), `dry run leaves ${link}`);

    const prune = runNode([cli, "skill", "prune-orphans", "--apply"], env);
    assert.equal(prune.status, 0, prune.output);
    for (const link of expected) assert.throws(() => fs.lstatSync(link), `prune-orphans removed ${link}`);
    assert.ok(fs.lstatSync(userLink).isSymbolicLink(), "the user's dangling link remains");

    const after = runBash([doctorScript, "--installed"], env);
    assert.doesNotMatch(after.output, /^orphan: /m, "doctor reports no orphans after prune");
  }

  // --- 7. The shell installer uses the same skill cache as Node ---
  {
    const home = seedHarnessHomes(makeTempDir("roborepo-skill-link-home-"));
    const stateRoot = path.join(home, ".roborepo-alt");
    const repair = runBash([repairScript], envFor(home, stateRoot));
    assert.equal(repair.status, 0, repair.output);
    for (const dir of harnessSkillsDirs(home)) {
      const link = path.join(dir, "roborepo-support");
      assert.equal(fs.readlinkSync(link), path.join(stateRoot, "skills", "roborepo-support"), `${link} points into the state root's cache`);
    }
    const doctor = runBash([doctorScript, "--installed"], envFor(home, stateRoot));
    assert.doesNotMatch(doctor.output, /^fail: .*roborepo-support/m, "doctor accepts links into a non-default state root");
  }

  // --- 8. The shell installer heals a dangling link at a RoboRepo skill name ---
  {
    const home = seedHarnessHomes(makeTempDir("roborepo-skill-link-home-"));
    const stateRoot = path.join(home, ".roborepo");
    const link = path.join(home, ".claude", "skills", "roborepo-support");
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(path.join(home, "old-scratch", "skills", "roborepo-support"), link);
    const repair = runBash([repairScript], envFor(home, stateRoot));
    assert.equal(repair.status, 0, repair.output);
    assert.equal(fs.readlinkSync(link), path.join(stateRoot, "skills", "roborepo-support"), "repair relinks the dangling link");
    assert.doesNotMatch(repair.output, /skip \(unmanaged symlink\)/, "no skip line for the dangling link");
  }
  // --- 9. roborepo update: dry run projects relinks and removes nothing; a real run heals and prunes ---
  {
    const home = seedHarnessHomes(makeTempDir("roborepo-skill-link-home-"));
    const stateRoot = path.join(home, ".roborepo");
    const env = envFor(home, stateRoot);
    // telemetry-marker belongs to the telemetry package, which the update will link once enabled.
    const enable = runNode([cli, "package", "enable", "telemetry"], env);
    assert.equal(enable.status, 0, enable.output);
    const enabledLink = path.join(home, ".claude", "skills", "telemetry-marker");
    fs.rmSync(enabledLink, { force: true });
    fs.symlinkSync(path.join(home, "old-scratch", "dev-state", "skills", "telemetry-marker"), enabledLink);
    // A known skill name the update will not link, pointing at nothing.
    const staleLink = path.join(home, ".claude", "skills", "case-study");
    fs.symlinkSync(path.join(home, "old-scratch", "dev-state", "skills", "case-study"), staleLink);
    // A workspace skill: a development-mode install does not link it, so the update removes it.
    const wsSkill = path.join(home, "workspace", "skills", "my-dev-workspace-skill");
    fs.mkdirSync(wsSkill, { recursive: true });
    fs.writeFileSync(path.join(wsSkill, "SKILL.md"), "---\nname: my-dev-workspace-skill\ndescription: Test.\n---\n\nBody.\n");
    const wsLink = path.join(home, ".claude", "skills", "my-dev-workspace-skill");
    fs.symlinkSync(path.join(home, "old-scratch", "dev-state", "skills", "my-dev-workspace-skill"), wsLink);

    const dry = runNode([cli, "update", "--dry-run"], env);
    assert.equal(dry.status, 0, dry.output);
    assert.match(dry.output, new RegExp(`would remove: ${wsLink} `), `development-mode dry run removes the workspace link:\n${dry.output}`);
    assert.match(dry.output, new RegExp(`would relink: ${enabledLink} `), `dry run projects the relink:\n${dry.output}`);
    assert.match(dry.output, new RegExp(`would remove: ${staleLink} `), `dry run lists the removal:\n${dry.output}`);
    assert.ok(!fs.existsSync(enabledLink) && fs.lstatSync(enabledLink).isSymbolicLink(), "dry run leaves the broken link as it was");
    assert.ok(fs.lstatSync(staleLink).isSymbolicLink(), "dry run leaves the orphan in place");

    const update = runNode([cli, "update"], env);
    assert.equal(update.status, 0, update.output);
    assert.equal(fs.readlinkSync(enabledLink), path.join(stateRoot, "skills", "telemetry-marker"), "update relinks the broken link");
    assert.ok(fs.existsSync(path.join(enabledLink, "SKILL.md")), "the relinked skill resolves");
    assert.doesNotMatch(update.output, new RegExp(`skip .*${enabledLink}`), "no skip line for the healed link");
    assert.throws(() => fs.lstatSync(staleLink), "update removes the orphan");
    assert.match(update.output, new RegExp(`removed: ${staleLink} `), "update prints the removal");
  }

  // --- 10. A relative state root still produces absolute, working links ---
  {
    const home = seedHarnessHomes(makeTempDir("roborepo-skill-link-home-"));
    const result = spawnSync("bash", [repairScript], { env: envFor(home, ".roborepo-rel"), cwd: home, encoding: "utf8" });
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
    const link = path.join(home, ".claude", "skills", "roborepo-support");
    assert.ok(path.isAbsolute(fs.readlinkSync(link)), `${link} stores an absolute target`);
    assert.ok(fs.existsSync(path.join(link, "SKILL.md")), `${link} resolves`);

    // A ".." root through sync-global: the shell's link must point where Node resolves the root,
    // spelled the same way, or each side treats the other's link as foreign.
    const home2 = seedHarnessHomes(makeTempDir("roborepo-skill-link-home-"));
    const sub = path.join(home2, "sub");
    fs.mkdirSync(sub);
    const relRoot = "../.roborepo-dotdot/./state";
    const expectedCache = path.join(fs.realpathSync(home2), ".roborepo-dotdot", "state", "skills", "roborepo-support");
    const sync = spawnSync(process.execPath, [cli, "skill", "sync-global"], { env: envFor(home2, relRoot), cwd: sub, encoding: "utf8" });
    assert.equal(sync.status, 0, `${sync.stdout}${sync.stderr}`);
    const link2 = path.join(home2, ".claude", "skills", "roborepo-support");
    assert.equal(fs.readlinkSync(link2), expectedCache, "sync-global links into the root Node resolved");

    // A shell that Node starts in another folder (skill adopt runs the installer from the repo
    // folder) must see the root Node resolved, not re-resolve the relative value there.
    const stateLib = path.join(repoRoot, "scripts", "install", "state-lib.sh");
    const roots = path.join(repoRoot, "scripts", "cli", "roots.mjs");
    const probe = `import(${JSON.stringify(roots)}).then((m) => { const r = require("node:child_process").spawnSync("bash", ["-c", 'source "$0"; cli_state_dir', ${JSON.stringify(stateLib)}], { cwd: ${JSON.stringify(repoRoot)}, encoding: "utf8" }); console.log(JSON.stringify({ node: m.STATE_ROOT, shell: r.stdout.trim() })); })`;
    const probed = spawnSync(process.execPath, ["-e", probe], { env: envFor(home2, relRoot), cwd: sub, encoding: "utf8" });
    assert.equal(probed.status, 0, probed.stderr);
    const { node: nodeRoot, shell: shellRoot } = JSON.parse(probed.stdout.trim().split("\n").pop());
    assert.equal(shellRoot, nodeRoot, "a child shell started elsewhere uses Node's resolved root");

    // The shell on its own spells every root, absolute or relative, the way path.resolve does.
    const realSub = fs.realpathSync(sub);
    const spellings = [`${home2}//abs/./state/`, `${home2}/a/../b`, "/-n", "/-e/x", "rel/./x", "../up"];
    for (const value of spellings) {
      const out = spawnSync("bash", ["-c", 'set -euo pipefail; source "$0"; cli_state_dir', stateLib], {
        env: { ...process.env, ROBOREPO_STATE_ROOT: value }, cwd: realSub, encoding: "utf8",
      });
      assert.equal(out.status, 0, out.stderr);
      assert.equal(out.stdout.trim(), path.resolve(realSub, value), `cli_state_dir spells ${value} as Node does`);
    }
    const slashHome = spawnSync("bash", ["-c", 'set -euo pipefail; source "$0"; cli_state_dir', stateLib], {
      env: { ...process.env, HOME: `${home2}/`, ROBOREPO_STATE_ROOT: "" }, encoding: "utf8",
    });
    assert.equal(slashHome.stdout.trim(), path.join(home2, ".roborepo"), "the default root collapses a trailing slash in HOME");
  }

  // --- 11. A skill link that cannot be written fails the package enable ---
  {
    const home = seedHarnessHomes(makeTempDir("roborepo-skill-link-home-"));
    const stateRoot = path.join(home, ".roborepo");
    const skillsDir = path.join(home, ".claude", "skills");
    fs.rmSync(skillsDir, { recursive: true, force: true });
    fs.writeFileSync(skillsDir, "not a folder\n");
    const enable = runNode([cli, "package", "enable", "telemetry"], envFor(home, stateRoot));
    assert.notEqual(enable.status, 0, `enable reports the failed skill link:\n${enable.output}`);
  }
} finally {
  for (const dir of tempRoots) fs.rmSync(dir, { recursive: true, force: true });
}

console.log("skill-link-integrity-check: ok");
