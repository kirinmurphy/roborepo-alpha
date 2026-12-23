#!/usr/bin/env node
// Core hooks share their targets with package installs: ~/.codex/hooks.json takes package hook
// entries, and ~/.codex/hooks/ and ~/.claude/hooks/ take package scripts. These checks prove the
// `hook_fragment` and `managed_files` manifest rows install core hooks beside package hooks without
// moving them (Codex keys trust by position), and remove only what RoboRepo wrote.
import { seedHookSnapshot } from "./lib/hook-snapshot.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { hostHarnessIsolationEnv } from "./portal-ui/host-harness-isolation.mjs";
import { makeAppRoot, makeCliEnv } from "./app-root-fixture.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const cli = path.join(repoRoot, "scripts/cli/main.mjs");
const rowsCli = path.join(repoRoot, "scripts/cli/shared-target-rows.mjs");
const coreCodex = JSON.parse(fs.readFileSync(path.join(repoRoot, "generated/codex/hooks.json"), "utf8")).hooks;
// Every file the row installs, including ones in subdirectories (git/), as paths relative to hooks/.
const coreHooksSource = path.join(repoRoot, "globals/harnesses/codex/hooks");
const coreScripts = fs.readdirSync(coreHooksSource, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => path.relative(coreHooksSource, path.join(entry.parentPath, entry.name)));
// The conflict cases edit top-level scripts.
const topLevelScripts = coreScripts.filter((name) => !name.includes(path.sep));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-shared-target-rows-"));
try {
  standalonePermissionManifestDiscovery();
  baseInstallShipsTheGitHooksItsConfigPointsAt();
  bundlesShipTheSafeguardsCore();
  coreHooksInstallAfterPackageHooks();
  updateShipsHooksNewToASelectedBundle();
  removingBundlePreservesSharedRows();
  scriptCopiesFollowConflictPolicy();
  linksOutsideTheCheckoutAreNeverWrittenThrough();
  retiredScriptsDoNotOutliveTheirSource();
  singleFileHookFollowsItsRecordedHash();
  bashStagingReusesAnIdenticalCopy();
  stagingAndInstalledChecksTolerateBrokenFiles();
  console.log("shared-target-rows-check: ok");
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

// The base root configs point agent git at <home>/git-hooks. A base-only install must ship that
// directory, or agent shells would run no git hooks at all: not the push backstop, and not the
// repo's own hooks either.
function baseInstallShipsTheGitHooksItsConfigPointsAt() {
  const { home, env } = makeHome("base-only");
  run(env, cli, "bundle", "apply", "base");
  const source = path.join(repoRoot, "globals/system/git-hooks");
  for (const harness of [".claude", ".codex"]) {
    for (const name of fs.readdirSync(source)) {
      const installed = path.join(home, harness, "git-hooks", name);
      assert.ok(fs.existsSync(installed), `base installs ${harness}/git-hooks/${name}`);
      assert.equal(fs.statSync(installed).mode & 0o111, fs.statSync(path.join(source, name)).mode & 0o111, `${harness}/git-hooks/${name} keeps its mode`);
    }
  }

  // A permissions render installs Claude's write-scope entry, which the base settings register, so it
  // must bring the safeguards core the entry loads: without it the entry fails closed and asks on
  // every file access, even inside the repo.
  run(env, "--input-type=module", "-e", `import { renderPermissionsToHome } from ${JSON.stringify(path.join(repoRoot, "scripts/cli/permissions-render.mjs"))}; renderPermissionsToHome({ home: process.env.HOME });`);
  const project = path.join(home, "project");
  fs.mkdirSync(path.join(project, ".git"), { recursive: true });
  const read = spawnSync(process.execPath, [path.join(home, ".claude", "hooks", "provider", "repo-write-scope.mjs")], {
    input: JSON.stringify({ cwd: project, tool_name: "Read", tool_input: { file_path: path.join(project, "a.txt") } }),
    encoding: "utf8",
    env,
  });
  assert.equal(read.status, 0, read.stderr);
  assert.equal(JSON.parse(read.stdout).hookSpecificOutput.permissionDecision, "allow", "a base-only home's write-scope entry allows a read inside the repo");

  // A render installs a missing core file but never replaces one the person edited.
  const edited = path.join(home, ".claude", "safeguards", "answer.mjs");
  const missing = path.join(home, ".claude", "safeguards", "bridge.mjs");
  // A dangling link counts as present: writing through it would create its foreign target.
  const dangling = path.join(home, ".claude", "safeguards", "push-guard.mjs");
  const foreignTarget = path.join(home, "elsewhere", "push-guard.mjs");
  fs.writeFileSync(edited, "// edited by the person\n");
  fs.rmSync(missing);
  fs.rmSync(dangling);
  // The target's folder exists, so a write-through would succeed and the assertion below would see it.
  fs.mkdirSync(path.dirname(foreignTarget), { recursive: true });
  fs.symlinkSync(foreignTarget, dangling);
  run(env, "--input-type=module", "-e", `import { renderPermissionsToHome } from ${JSON.stringify(path.join(repoRoot, "scripts/cli/permissions-render.mjs"))}; renderPermissionsToHome({ home: process.env.HOME });`);
  assert.equal(fs.readFileSync(edited, "utf8"), "// edited by the person\n", "a render keeps an edited core file");
  assert.ok(fs.existsSync(missing), "a render installs a missing core file");
  assert.ok(fs.lstatSync(dangling).isSymbolicLink(), "a render keeps a dangling link in the core folder");
  assert.ok(!fs.existsSync(foreignTarget), "a render never writes through a dangling link");
}

// The hook entries load the safeguards core from beside hooks/, and fail closed without it. Claude's
// base settings register its write-scope entry whatever bundles are selected, so base ships Claude's
// core and removing the hooks bundle keeps it; Codex's entries come with the hooks bundle, and so does
// its core.
function bundlesShipTheSafeguardsCore() {
  const source = path.join(repoRoot, "globals/system/safeguards");
  const shipped = (home, harness, label) => {
    for (const name of fs.readdirSync(source)) {
      const installed = path.join(home, harness, "safeguards", name);
      assert.equal(fs.readFileSync(installed, "utf8"), fs.readFileSync(path.join(source, name), "utf8"), `${label} installs ${harness}/safeguards/${name}`);
    }
  };
  const base = makeHome("base-safeguards");
  run(base.env, cli, "bundle", "apply", "base");
  shipped(base.home, ".claude", "base");
  const hooks = makeHome("hooks-safeguards");
  run(hooks.env, cli, "bundle", "apply", "hooks");
  shipped(hooks.home, ".codex", "hooks");

  const { home, env } = makeHome("hooks-removed");
  run(env, cli, "bundle", "apply", "base");
  run(env, "--input-type=module", "-e", `import { renderPermissionsToHome } from ${JSON.stringify(path.join(repoRoot, "scripts/cli/permissions-render.mjs"))}; renderPermissionsToHome({ home: process.env.HOME });`);
  run(env, cli, "bundle", "apply", "hooks");
  run(env, cli, "bundle", "remove", "hooks");
  shipped(home, ".claude", "removing hooks keeps what base");
  const project = path.join(home, "project");
  fs.mkdirSync(path.join(project, ".git"), { recursive: true });
  const write = spawnSync(process.execPath, [path.join(home, ".claude", "hooks", "provider", "repo-write-scope.mjs")], {
    input: JSON.stringify({ cwd: project, tool_name: "Write", tool_input: { file_path: path.join(project, "a.txt") } }),
    encoding: "utf8",
    env,
  });
  assert.equal(write.status, 0, write.stderr);
  assert.equal(JSON.parse(write.stdout).hookSpecificOutput.permissionDecision, "allow", "after removing hooks, the write-scope entry still allows a write inside the repo");
}

function removingBundlePreservesSharedRows() {
  const appRoot = makeAppRoot({ includeGenerated: true });
  const { home } = makeHome("shared-bundle-rows");
  const env = makeCliEnv({ appRoot, home });
  const fixtureCli = path.join(appRoot, "scripts", "cli", "main.mjs");
  const manifest = path.join(appRoot, "manifests", "platform", "presets.json");
  const catalog = JSON.parse(fs.readFileSync(manifest, "utf8"));
  catalog.bundles.push(
    { id: "shared-left", label: "Shared left", rows: ["claude:hooks"] },
    { id: "shared-right", label: "Shared right", rows: ["claude:hooks"] },
    { id: "shared-parent", label: "Shared parent", rows: [], requires: ["shared-right"] },
  );
  fs.writeFileSync(manifest, JSON.stringify(catalog));
  try {
    run(env, fixtureCli, "bundle", "apply", "shared-left", "shared-parent");
    const script = path.join(home, ".claude", "hooks", "write-guard.mjs");
    assert.ok(fs.existsSync(script), "the shared row is installed");
    run(env, fixtureCli, "bundle", "remove", "shared-left");
    assert.ok(fs.existsSync(script), "a row remains installed through another effective bundle");
    run(env, fixtureCli, "bundle", "remove", "shared-parent");
    assert.equal(fs.existsSync(script), false, "the row is removed after its final effective owner leaves");

    catalog.default = ["unknown-first", "unknown-second"];
    fs.writeFileSync(manifest, JSON.stringify(catalog));
    const invalid = spawnSync(process.execPath, [fixtureCli, "bundle", "status"], { env, encoding: "utf8" });
    assert.notEqual(invalid.status, 0, "unknown default bundles invalidate the catalog");
    for (const id of catalog.default) assert.match(invalid.stderr, new RegExp(`default: unknown bundle: ${id}`));
  } finally {
    fs.rmSync(appRoot, { recursive: true, force: true });
  }
}

function coreHooksInstallAfterPackageHooks() {
  const { home, env } = makeHome("bundle");
  run(env, cli, "bundle", "apply", "--default");
  run(env, cli, "package", "enable", "telemetry");
  const hooksPath = path.join(home, ".codex", "hooks.json");
  const before = handlerPositions(hooksPath);
  fs.mkdirSync(path.join(home, ".codex", "hooks"), { recursive: true });
  fs.writeFileSync(path.join(home, ".codex", "hooks", "package-script.mjs"), "// package\n");

  const installed = JSON.parse(run({ ...env, ...hostHarnessIsolationEnv(home) }, "--input-type=module", "-e", `
    import { installCoreHooks } from ${JSON.stringify(new URL("../cli/hook-core-install.mjs", import.meta.url).href)};
    console.log(JSON.stringify(await installCoreHooks("codex")));
  `));
  assert.equal(installed.ok, true, "portal core installer applies the real bundle");
  assert.equal(installed.status.groups.find((group) => group.owner === "core").state, "unknown",
    "installation works without Codex, but cannot claim hooks are trusted");
  assert.equal(installed.status.reviewLaunch.supported, false, "no launcher is offered without a runtime");
  const after = handlerPositions(hooksPath);
  for (const [command, position] of before) {
    assert.equal(after.get(command), position, `package hook kept its trust position: ${command}`);
  }
  for (const handler of handlers(coreCodex)) assert.ok(after.has(handler), `core hook installed: ${handler}`);
  for (const script of coreScripts) assert.ok(fs.existsSync(path.join(home, ".codex", "hooks", script)), `core script copied: ${script}`);
  for (const script of coreScripts.filter((name) => fs.statSync(path.join(coreHooksSource, name)).mode & 0o111)) {
    assert.ok(fs.statSync(path.join(home, ".codex", "hooks", script)).mode & 0o111, `core script stays executable: ${script}`);
  }
  assert.equal(fs.readdirSync(path.join(home, ".codex")).some((name) => name.startsWith("hooks_update_")), false,
    "no staged merge-review copy: the core hooks installed instead of colliding");
  assert.match(run(env, cli, "bundle", "check", "hooks"), /ok: hooks/);

  run(env, cli, "bundle", "apply", "hooks");
  assert.deepEqual([...handlerPositions(hooksPath)], [...after], "reapplying the bundle changes nothing");

  const withoutLabels = JSON.parse(fs.readFileSync(hooksPath, "utf8"));
  for (const entries of Object.values(withoutLabels.hooks)) {
    for (const entry of entries) for (const hook of entry.hooks || []) delete hook.statusMessage;
  }
  fs.writeFileSync(hooksPath, JSON.stringify(withoutLabels));
  run(env, cli, "bundle", "apply", "hooks");
  const labelled = JSON.parse(fs.readFileSync(hooksPath, "utf8"));
  const labels = Object.values(labelled.hooks).flatMap((entries) => entries.flatMap((entry) => entry.hooks || []))
    .map((hook) => hook.statusMessage).filter(Boolean);
  const expectedLabels = [
    "RoboRepo: command permissions",
    "RoboRepo: concise command output",
    "RoboRepo: protected branch push",
    "RoboRepo: unmanaged skills check",
    "RoboRepo: verified command approval",
  ];
  assert.deepEqual(labels.sort(), expectedLabels.sort(),
    "reapplying upgrades the native review labels on existing core hooks");
  assert.deepEqual([...handlerPositions(hooksPath)], [...after], "labelling preserves every hook's command and position");
  run(env, cli, "bundle", "apply", "hooks");
  assert.deepEqual(JSON.parse(fs.readFileSync(hooksPath, "utf8")), labelled, "label reconciliation is idempotent");

  // Enabling the telemetry package records no telemetry bundle, so nothing keeps hooks applied.
  assert.doesNotMatch(run(env, cli, "bundle", "remove", "hooks"), /kept: hooks/);
  const removed = handlerPositions(hooksPath);
  assert.deepEqual([...removed], [...before], "removal leaves exactly the package hooks, at their positions");
  assert.ok(fs.existsSync(path.join(home, ".codex", "hooks", "package-script.mjs")), "package script survives removal");
  for (const script of coreScripts) assert.ok(!fs.existsSync(path.join(home, ".codex", "hooks", script)), `core script removed: ${script}`);
}

// `update` applies the selected bundles. A machine that selected hooks before a release added a
// handler to an existing core group must get the new script and only the new handler: the group's
// installed handlers keep their trust positions and are not added a second time.
function updateShipsHooksNewToASelectedBundle() {
  const { home, env } = makeHome("upgrade");
  run(env, cli, "bundle", "apply", "--selected");
  assert.ok(fs.existsSync(path.join(home, ".codex", "git-hooks", "pre-push")), "first install applies the defaults");
  assert.ok(!fs.existsSync(path.join(home, ".codex", "hooks.json")), "first install selects no hooks yet");

  run(env, cli, "bundle", "apply", "hooks");
  const hooksPath = path.join(home, ".codex", "hooks.json");
  const added = "protected-branch-push.mjs";
  const userCommand = "node my-own-check.mjs";
  // The install as an older release left it: the core group without the newer handler, and a
  // handler of the user's own in that group.
  const older = JSON.parse(fs.readFileSync(hooksPath, "utf8"));
  for (const group of older.hooks.PreToolUse) {
    if (group.hooks.some((hook) => hook.command.includes(added))) {
      group.hooks = [...group.hooks.filter((hook) => !hook.command.includes(added)), { type: "command", command: userCommand }];
    }
  }
  fs.writeFileSync(hooksPath, JSON.stringify(older));
  for (const harness of [".claude", ".codex"]) fs.rmSync(path.join(home, harness, "hooks", added));
  const before = handlerPositions(hooksPath);

  run(env, cli, "bundle", "apply", "--selected");
  for (const harness of [".claude", ".codex"]) {
    assert.ok(fs.existsSync(path.join(home, harness, "hooks", added)), `update ships the new script to ${harness}`);
  }
  const after = handlerPositions(hooksPath);
  for (const [command, position] of before) assert.equal(after.get(command), position, `kept its trust position: ${command}`);
  const installedHooks = JSON.parse(fs.readFileSync(hooksPath, "utf8")).hooks;
  const installed = commands(installedHooks);
  assert.equal(installed.filter((command) => command.includes(added)).length, 1, "the new handler is installed once");
  const claudeInstalled = commands(JSON.parse(fs.readFileSync(path.join(home, ".claude", "settings.json"), "utf8")).hooks);
  assert.equal(claudeInstalled.filter((command) => command.includes(added)).length, 1, "the new handler is registered once for Claude");
  const installedHandlers = handlers(installedHooks);
  assert.equal(installedHandlers.length, new Set(installedHandlers).size, "no handler is installed twice for one event");

  // An older merge re-added the whole grown group, so the core handlers it already had appear twice.
  // The next update keeps each one's first copy, where its trust is, and drops the rest.
  const duplicated = JSON.parse(fs.readFileSync(hooksPath, "utf8"));
  const coreGroup = coreCodex.PreToolUse.find((group) => group.hooks.some((hook) => hook.command.includes(added)));
  duplicated.hooks.PreToolUse.push(structuredClone(coreGroup));
  fs.writeFileSync(hooksPath, JSON.stringify(duplicated));
  run(env, cli, "bundle", "apply", "--selected");
  const collapsed = handlers(JSON.parse(fs.readFileSync(hooksPath, "utf8")).hooks);
  assert.equal(collapsed.length, new Set(collapsed).size, "update removes repeated core handlers within each event");
  assert.deepEqual([...handlerPositions(hooksPath)], [...after], "every first copy keeps its trust position");

  run(env, cli, "bundle", "remove", "hooks");
  const left = fs.existsSync(hooksPath) ? commands(JSON.parse(fs.readFileSync(hooksPath, "utf8")).hooks) : [];
  assert.deepEqual(left, [userCommand], "removal takes every core handler and leaves the user's, even in a shared group");
}

function scriptCopiesFollowConflictPolicy() {
  const { home, env } = makeHome("policy");
  const hooksDir = path.join(home, ".codex", "hooks");
  const row = ["managed_files", "codex", "globals/harnesses/codex/hooks", hooksDir];
  const [first, second] = topLevelScripts;
  const statePath = path.join(env.ROBOREPO_STATE_ROOT, "config-state", "managed-files.json");

  // An older copy RoboRepo wrote and nobody edited is updated in place.
  fs.mkdirSync(hooksDir, { recursive: true });
  fs.writeFileSync(path.join(hooksDir, first), "// older roborepo copy\n");
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  fs.writeFileSync(statePath, JSON.stringify({ version: 1, files: { [path.join(hooksDir, first)]: sha256("// older roborepo copy\n") } }));
  // A copy the user edited is not RoboRepo's to overwrite.
  fs.writeFileSync(path.join(hooksDir, second), "// user edit\n");

  const abort = spawnSync(process.execPath, [rowsCli, "apply", ...row], { env: { ...env, ROBOREPO_ON_CONFLICT: "abort" }, encoding: "utf8" });
  assert.notEqual(abort.status, 0, "abort policy stops on an edited copy");
  assert.equal(fs.readFileSync(path.join(hooksDir, second), "utf8"), "// user edit\n");

  run({ ...env, ROBOREPO_ON_CONFLICT: "keep" }, rowsCli, "apply", ...row);
  assert.equal(fs.readFileSync(path.join(hooksDir, first), "utf8"), source(first), "unedited older copy updated");
  assert.equal(fs.readFileSync(path.join(hooksDir, second), "utf8"), "// user edit\n", "keep policy leaves the edit");
  const stem = path.basename(second, path.extname(second));
  assert.ok(fs.readdirSync(hooksDir).some((name) => name.startsWith(`${stem}_update_`)), "keep policy stages RoboRepo's version");

  assert.match(run(env, rowsCli, "remnants", ...row), new RegExp(escape(first)), "the owned copy is reported as a remnant");
  run(env, rowsCli, "remove", ...row);
  assert.ok(!fs.existsSync(path.join(hooksDir, first)), "owned copy removed");
  assert.equal(fs.readFileSync(path.join(hooksDir, second), "utf8"), "// user edit\n", "edited copy survives removal");
  assert.equal(run(env, rowsCli, "remnants", ...row).trim(), "", "nothing RoboRepo owns is left");

  run({ ...env, ROBOREPO_ON_CONFLICT: "overwrite" }, rowsCli, "apply", ...row);
  assert.equal(fs.readFileSync(path.join(hooksDir, second), "utf8"), source(second), "overwrite policy replaces the edit");
  assert.ok(fs.readdirSync(hooksDir).some((name) => name.startsWith(`${stem}_original_`)), "overwrite policy backs up the edit");
}

// A user can link a hook script to their own copy elsewhere (a dotfiles repo). Even when that file
// matches what RoboRepo last recorded, an update must not write into it.
function linksOutsideTheCheckoutAreNeverWrittenThrough() {
  const { home, env } = makeHome("links");
  const hooksDir = path.join(home, ".codex", "hooks");
  const row = ["managed_files", "codex", "globals/harnesses/codex/hooks", hooksDir];
  const [script] = topLevelScripts;
  const external = path.join(tmp, "links-dotfiles", script);
  fs.mkdirSync(path.dirname(external), { recursive: true });
  fs.writeFileSync(external, "// my dotfiles copy\n");
  fs.mkdirSync(hooksDir, { recursive: true });
  fs.symlinkSync(external, path.join(hooksDir, script));
  recordHashes(env, { [path.join(hooksDir, script)]: sha256("// my dotfiles copy\n") });

  run({ ...env, ROBOREPO_ON_CONFLICT: "keep" }, rowsCli, "apply", ...row);
  assert.equal(fs.readFileSync(external, "utf8"), "// my dotfiles copy\n", "keep: the linked file is untouched");
  assert.ok(fs.lstatSync(path.join(hooksDir, script)).isSymbolicLink(), "keep: the link stays");
  assert.equal(run(env, rowsCli, "remnants", ...row).includes(script), false, "a link is never reported as RoboRepo's");

  run(env, rowsCli, "remove", ...row);
  assert.ok(fs.lstatSync(path.join(hooksDir, script)).isSymbolicLink(), "removal leaves the user's link");

  run({ ...env, ROBOREPO_ON_CONFLICT: "overwrite" }, rowsCli, "apply", ...row);
  assert.equal(fs.readFileSync(external, "utf8"), "// my dotfiles copy\n", "overwrite: the linked file is untouched");
  assert.equal(fs.lstatSync(path.join(hooksDir, script)).isSymbolicLink(), false, "overwrite: a regular file replaces the link");
  assert.equal(fs.readFileSync(path.join(hooksDir, script), "utf8"), source(script));
}

// A script a later version renames or drops must not stay installed from an earlier one.
function retiredScriptsDoNotOutliveTheirSource() {
  const { home, env } = makeHome("retired");
  const hooksDir = path.join(home, ".codex", "hooks");
  const row = ["managed_files", "codex", "globals/harnesses/codex/hooks", hooksDir];
  fs.mkdirSync(hooksDir, { recursive: true });
  const retired = path.join(hooksDir, "renamed-away.mjs");
  const edited = path.join(hooksDir, "dropped-but-edited.mjs");
  fs.writeFileSync(retired, "// shipped by an older version\n");
  fs.writeFileSync(edited, "// user edit\n");
  recordHashes(env, { [retired]: sha256("// shipped by an older version\n"), [edited]: sha256("// shipped originally\n") });

  assert.match(run(env, rowsCli, "remnants", ...row), /renamed-away\.mjs/, "uninstall's remnant check sees the retired copy");
  run(env, rowsCli, "apply", ...row);
  assert.ok(!fs.existsSync(retired), "update removes an unedited script whose source is gone");
  assert.equal(fs.readFileSync(edited, "utf8"), "// user edit\n", "an edited one stays with the user");

  // Uninstall reaches a retired script too, from the hash record alone.
  fs.writeFileSync(retired, "// shipped by an older version\n");
  recordHashes(env, { [retired]: sha256("// shipped by an older version\n") });
  run(env, rowsCli, "remove", ...row);
  assert.ok(!fs.existsSync(retired), "uninstall removes a retired script");
}

// OpenCode's row installs one file, not a folder. Its manifest kind decides whether an older copy
// RoboRepo wrote is refreshed or mistaken for a user's edit, so this runs the real bundle.
function singleFileHookFollowsItsRecordedHash() {
  const { home, env } = makeHome("single-file");
  const hooksDir = path.join(home, ".config", "opencode", "roborepo", "hooks");
  const name = "minimize-bash-output.mjs";
  const hook = path.join(hooksDir, name);
  fs.mkdirSync(path.join(home, ".config", "opencode"), { recursive: true });
  const update = (timestamp) => run({ ...env, ROBOREPO_INSTALL_TIMESTAMP: timestamp }, cli, "bundle", "apply", "hooks");

  update("20260101-000000");
  assert.equal(fs.readFileSync(hook, "utf8"), source(name), "first install copies the hook");

  const older = "// an older version RoboRepo shipped\n";
  fs.writeFileSync(hook, older);
  recordHashes(env, { [hook]: sha256(older) });
  update("20260101-000001");
  assert.equal(fs.readFileSync(hook, "utf8"), source(name), "an unedited older copy is refreshed");
  assert.deepEqual(fs.readdirSync(hooksDir), [name], "a refresh stages nothing");

  fs.writeFileSync(hook, "// user edit\n");
  update("20260101-000002");
  update("20260101-000003");
  assert.equal(fs.readFileSync(hook, "utf8"), "// user edit\n", "keep leaves the edit");
  const staged = "minimize-bash-output_update_20260101-000002.mjs";
  assert.deepEqual(fs.readdirSync(hooksDir).sort(), [name, staged], "a repeated conflict reuses the identical staged copy");
  fs.writeFileSync(path.join(hooksDir, staged), "// an older candidate\n");
  update("20260101-000004");
  assert.equal(fs.readdirSync(hooksDir).length, 3, "a changed candidate is staged again");

  const row = ["managed_files", "opencode", `globals/harnesses/codex/hooks/${name}`, hook];
  run({ ...env, ROBOREPO_ON_CONFLICT: "overwrite", ROBOREPO_INSTALL_TIMESTAMP: "20260101-000005" }, rowsCli, "apply", ...row);
  assert.equal(fs.readFileSync(hook, "utf8"), source(name), "overwrite installs RoboRepo's version");
  assert.match(run(env, rowsCli, "remnants", ...row), new RegExp(escape(name)), "the installed copy is reported as a remnant");
  run(env, rowsCli, "remove", ...row);
  assert.equal(fs.readFileSync(hook, "utf8"), "// user edit\n", "removal puts the user's version back");
  run(env, rowsCli, "remove", ...row);
  assert.equal(fs.readFileSync(hook, "utf8"), "// user edit\n", "removal never deletes an edited file");

  // A folder in the way is the user's: it is kept or moved aside, never written into.
  fs.rmSync(hook);
  fs.mkdirSync(hook);
  fs.writeFileSync(path.join(hook, "mine.txt"), "mine");
  run(env, rowsCli, "apply", ...row);
  run({ ...env, ROBOREPO_INSTALL_TIMESTAMP: "20260101-000007" }, rowsCli, "apply", ...row);
  assert.deepEqual(fs.readdirSync(hook), ["mine.txt"], "keep leaves a folder in the way alone");
  const besideFolder = () => fs.readdirSync(hooksDir).filter((entry) => entry.startsWith(`${name}_update_`));
  assert.equal(besideFolder().length, 1, "the copy staged beside a folder is reused");
  fs.rmSync(path.join(hook, "mine.txt"));
  run(env, rowsCli, "remove", ...row);
  assert.deepEqual(fs.readdirSync(hook), [], "removal leaves the user's empty folder");
  assert.deepEqual(besideFolder(), [], "removal clears the copy staged beside it");
  fs.writeFileSync(path.join(hook, "mine.txt"), "mine");
  run({ ...env, ROBOREPO_ON_CONFLICT: "overwrite" }, rowsCli, "apply", ...row);
  assert.equal(fs.readFileSync(hook, "utf8"), source(name), "overwrite moves the folder aside");
}

function stagingAndInstalledChecksTolerateBrokenFiles() {
  const { home, env } = makeHome("broken-files");
  const evaluate = (code) => run(env, "--input-type=module", "-e", code);
  const target = path.join(home, "script.mjs");
  const candidate = path.join(home, "candidate.mjs");
  const unreadable = path.join(home, "script_update_20260101-000001.mjs");
  fs.writeFileSync(target, "// user edit\n");
  fs.writeFileSync(candidate, "// candidate\n");
  fs.writeFileSync(unreadable, "// candidate\n", { mode: 0o000 });
  const staged = evaluate(`import { stageCandidate } from ${JSON.stringify(path.join(repoRoot, "scripts/cli/staging-lib.mjs"))}; console.log(stageCandidate(${JSON.stringify(candidate)}, ${JSON.stringify(target)}));`).trim();
  assert.equal(fs.readFileSync(staged, "utf8"), "// candidate\n", "staging works beside an unreadable old copy");

  const hook = path.join(home, "hook.mjs");
  const row = { kind: "managed_files", harness: "opencode", srcRel: "globals/harnesses/codex/hooks/minimize-bash-output.mjs", homeAbs: hook };
  const installed = () => evaluate(`import { sharedTargetInstalled } from ${JSON.stringify(rowsCli)}; console.log(sharedTargetInstalled(${JSON.stringify(row)}));`).trim();
  fs.symlinkSync(path.join(home, "missing.mjs"), hook);
  assert.equal(installed(), "false", "a dangling link is not an installed hook");
  fs.rmSync(hook);
  fs.copyFileSync(path.join(repoRoot, row.srcRel), hook);
  assert.equal(installed(), "true");
}

// The bash installer has its own staging step for `managed_copy` rows; it must reuse a copy too.
function bashStagingReusesAnIdenticalCopy() {
  const { home, env } = makeHome("bash-staging");
  const target = path.join(home, "script.mjs");
  fs.writeFileSync(target, "// user edit\n");
  const stage = (timestamp) => {
    const result = spawnSync("bash", ["-c", 'repo_root="$1"; dry_run=0; source "$1/scripts/install/install-lib.sh"; stage_update_item "$2" "$3"', "bash",
      repoRoot, "globals/harnesses/codex/hooks/minimize-bash-output.mjs", target], { env: { ...env, ROBOREPO_INSTALL_TIMESTAMP: timestamp }, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
  };
  stage("20260101-000001");
  stage("20260101-000002");
  const copies = () => fs.readdirSync(home).filter((name) => name.startsWith("script_update_"));
  assert.deepEqual(copies(), ["script_update_20260101-000001.mjs"], "an identical staged copy is reused");
  fs.writeFileSync(path.join(home, copies()[0]), "// an older candidate\n");
  stage("20260101-000003");
  assert.equal(copies().length, 2, "a changed candidate is staged again");
}

function recordHashes(env, files) {
  const statePath = path.join(env.ROBOREPO_STATE_ROOT, "config-state", "managed-files.json");
  let current = {};
  try { current = JSON.parse(fs.readFileSync(statePath, "utf8")).files; } catch {}
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  fs.writeFileSync(statePath, JSON.stringify({ version: 1, files: { ...current, ...files } }));
}

function makeHome(name) {
  const home = path.join(tmp, name);
  fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
  fs.mkdirSync(path.join(home, ".codex"), { recursive: true });
  return { home, env: { ...process.env, HOME: home, ROBOREPO_STATE_ROOT: path.join(home, ".roborepo"), ROBOREPO_ON_CONFLICT: "keep" } };
}

function run(env, script, ...args) {
  const result = spawnSync(process.execPath, [script, ...args], { env, encoding: "utf8" });
  assert.equal(result.status, 0, `${path.basename(script)} ${args.join(" ")} failed:\n${result.stdout}\n${result.stderr}`);
  return result.stdout;
}

// Codex's trust key is "<file>:<event>:<group index>:<handler index>", so the position is the key.
function handlerPositions(hooksPath) {
  const hooks = JSON.parse(fs.readFileSync(hooksPath, "utf8")).hooks;
  const positions = new Map();
  for (const [event, groups] of Object.entries(hooks)) {
    groups.forEach((group, groupIndex) => group.hooks.forEach((hook, handlerIndex) => {
      positions.set(handlerKey(event, hook.command), `${event}:${groupIndex}:${handlerIndex}`);
    }));
  }
  return positions;
}

function handlers(fragment) {
  return Object.entries(fragment).flatMap(([event, groups]) =>
    groups.flatMap((group) => group.hooks.map((hook) => handlerKey(event, hook.command))));
}

function handlerKey(event, command) {
  return `${event}\t${command}`;
}

function commands(fragment) {
  return Object.values(fragment).flatMap((groups) => groups.flatMap((group) => group.hooks.map((hook) => hook.command)));
}

function source(name) {
  return fs.readFileSync(path.join(repoRoot, "globals/harnesses/codex/hooks", name), "utf8");
}

function sha256(text) {
  return crypto.createHash("sha256").update(text).digest("hex");
}

function escape(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function standalonePermissionManifestDiscovery() {
  const { home, env } = makeHome("standalone");
  const sourcePath = path.join(repoRoot, "globals/harnesses/codex/hooks/permission-check.mjs");
  const installed = path.join(home, "permission-check.mjs");
  fs.copyFileSync(sourcePath, installed);
  const input = JSON.stringify({ tool_name: "exec_command", tool_input: { command: "git push --force origin main" } });
  // The hook reads its manifest only from the snapshot under the state root. Nothing else names a
  // manifest it will use: not REPO_ROOT, not the recorded app root or install state, and not the
  // checkout its own file sits in.
  const empty = path.join(home, "no-snapshot");
  fs.mkdirSync(empty, { recursive: true });
  for (const [file, key] of [["app-root.json", "appRoot"], ["install-state.json", "repo"]]) {
    fs.writeFileSync(path.join(empty, file), JSON.stringify({ [key]: repoRoot }));
  }
  function reason(script, overrides) {
    const result = spawnSync(process.execPath, [script], { env: { ...env, ROBOREPO_STATE_ROOT: empty, ...overrides }, input, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    const output = JSON.parse(result.stdout).hookSpecificOutput;
    assert.equal(output.permissionDecision, "deny");
    return output.permissionDecisionReason;
  }
  const missing = /manifest not found .*hook-snapshot/;
  assert.match(reason(sourcePath, {}), missing, "the provider source does not read the checkout it sits in");
  assert.match(reason(installed, {}), missing, "a missing snapshot denies instead of relying on a confirmation prompt");
  assert.match(reason(installed, { REPO_ROOT: repoRoot }), missing, "REPO_ROOT is not a source of policy");
  const seeded = seedHookSnapshot(path.join(home, "with-snapshot"));
  for (const script of [sourcePath, installed]) {
    assert.match(reason(script, { ROBOREPO_STATE_ROOT: seeded }), /"git push --force" is deny/, "the snapshot's manifest decides");
  }
}
