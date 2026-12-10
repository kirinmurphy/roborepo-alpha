#!/usr/bin/env node
// Installed hooks decide what an agent may do without a prompt, and they run outside its sandbox.
// This check holds them to one source for the permission manifest and for the modules they import:
// the hook snapshot under the state root, which the CLI refreshes only in steps the developer
// approves.
//
// The application folder is the thing they must not read. In a development install it is the
// developer's own clone, which agents edit, so each case here edits the "checkout" a hook used to
// read (the recorded app root, the install state's repo, REPO_ROOT) and asserts the hook's decision
// does not move until the snapshot is refreshed.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  APPLIED_POLICY_FILENAME, HOOK_SNAPSHOT_DIRNAME, HOOK_SNAPSHOT_ENTRIES, POLICY_ENTRIES, POLICY_GUARDED_COMMANDS,
  hookSnapshotDir, pathResolvedAppRoot, policyFileDigests, relocateAppliedPolicy, writeHookSnapshot,
} from "../cli/hook-snapshot.mjs";
import { snapshotManifestPath } from "./lib/hook-snapshot.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const cli = path.join(repoRoot, "scripts/cli/main.mjs");
const HOOKS = {
  writeScope: path.join(repoRoot, "globals/harnesses/claude/hooks/repo-write-scope.mjs"),
  claudePush: path.join(repoRoot, "globals/system/hooks/claude/protected-branch-push.mjs"),
  codexPush: path.join(repoRoot, "globals/harnesses/codex/hooks/protected-branch-push.mjs"),
  codexPermissions: path.join(repoRoot, "globals/harnesses/codex/hooks/permission-check.mjs"),
  prune: path.join(repoRoot, "globals/system/hooks/claude/prune-side-session-notes.mjs"),
  worktreeEntry: path.join(repoRoot, "globals/harnesses/claude/hooks/worktree-entry-trust.mjs"),
};
// The push guard and write-scope entries decide nothing themselves: the safeguards core they load
// reads the policy, so the core is what must name the snapshot folder.
const SAFEGUARDS = {
  pushGuard: path.join(repoRoot, "globals/system/safeguards/push-guard.mjs"),
  writeScope: path.join(repoRoot, "globals/system/safeguards/write-scope.mjs"),
};
const SAFEGUARD_ENTRIES = new Set([HOOKS.writeScope, HOOKS.claudePush, HOOKS.codexPush]);
// Every hook RoboRepo installs, and the safeguards core they load, so a file added later is held
// to the same rule without being named.
const HOOK_FOLDERS = ["globals/system/hooks", "globals/harnesses/claude/hooks", "globals/harnesses/codex/hooks", "globals/system/safeguards"];
const allHookFiles = HOOK_FOLDERS.flatMap((folder) => fs.readdirSync(path.join(repoRoot, folder), { recursive: true })
  .filter((name) => name.endsWith(".mjs") || name.endsWith(".js"))
  .map((name) => path.join(repoRoot, folder, name)));

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-hook-snapshot-")));
try {
  // --- The hooks name the same folder the CLI writes, and nothing else ---------------------------
  // Hooks import only Node built-ins, so each carries the snapshot's folder name itself.
  for (const [name, file] of [...Object.entries(HOOKS).filter(([, file]) => !SAFEGUARD_ENTRIES.has(file)), ...Object.entries(SAFEGUARDS)]) {
    const source = fs.readFileSync(file, "utf8");
    assert.ok(source.includes(`'${HOOK_SNAPSHOT_DIRNAME}'`), `${name} reads the ${HOOK_SNAPSHOT_DIRNAME} folder`);
    for (const other of ["process.env.REPO_ROOT", "app-root.json", "install-state.json"]) {
      assert.ok(!source.includes(other), `${name} must not read policy or code through ${other}`);
    }
  }
  // A hook that loads code or reads RoboRepo state must be one of HOOKS above, which this check runs.
  const named = new Set(Object.values(HOOKS));
  for (const file of allHookFiles) {
    const source = fs.readFileSync(file, "utf8");
    const relative = path.relative(repoRoot, file);
    for (const other of ["process.env.REPO_ROOT", "app-root.json", "install-state.json"]) {
      assert.ok(!source.includes(other), `${relative} must not read policy or code through ${other}`);
    }
    if (/\bimport\(/.test(source)) assert.ok(named.has(file), `${relative} imports code at runtime: add it to HOOKS`);
  }
  // The modules hooks load, and everything they import or read beside themselves, stay inside the
  // snapshot: a file outside it would load from the checkout the snapshot was copied from, or fail.
  const inSnapshot = (relative) => HOOK_SNAPSHOT_ENTRIES.some((entry) => relative === entry || relative.startsWith(`${entry}/`));
  const HOOK_LOADED_MODULES = ["modules/retention/index.mjs", "modules/repositories/worktree-folder.mjs"];
  const pending = [...HOOK_LOADED_MODULES];
  const visited = new Set();
  while (pending.length) {
    const relative = pending.pop();
    if (visited.has(relative)) continue;
    visited.add(relative);
    assert.ok(inSnapshot(relative), `a hook loads ${relative}, which the hook snapshot does not hold`);
    if (!relative.endsWith(".mjs")) continue;
    const file = path.join(repoRoot, relative);
    const source = fs.readFileSync(file, "utf8");
    for (const match of [
      ...source.matchAll(/(?:\bfrom|\bimport\(?)\s*["'](\.{1,2}\/[^"']+)["']/g),
      ...source.matchAll(/new URL\(\s*["'](\.{1,2}\/[^"']+)["']\s*,\s*import\.meta\.url/g),
    ]) pending.push(path.relative(repoRoot, path.resolve(path.dirname(file), match[1])));
  }
  // Claude's and Codex's push guards both load the one core, so the delete case below covers both.
  for (const entry of [HOOKS.claudePush, HOOKS.codexPush]) {
    assert.ok(fs.readFileSync(entry, "utf8").includes("'push-guard.mjs'"), `${path.relative(repoRoot, entry)} loads the push guard core`);
  }
  assert.ok(HOOK_SNAPSHOT_ENTRIES.includes("manifests/inventory/agent-permissions.json"));
  assert.ok(HOOK_SNAPSHOT_ENTRIES.includes("modules/retention"), "the module the prune hook imports is in the snapshot");

  // --- A checkout the hooks used to read, and a state root seeded from it -----------------------
  const checkout = path.join(tmp, "checkout");
  for (const entry of HOOK_SNAPSHOT_ENTRIES) fs.cpSync(path.join(repoRoot, entry), path.join(checkout, entry), { recursive: true });
  const checkoutManifest = path.join(checkout, "manifests/inventory/agent-permissions.json");
  const state = path.join(tmp, "state");
  fs.mkdirSync(state);
  writeHookSnapshot(checkout, state);
  // Every route a hook once took to the checkout still points at it.
  fs.writeFileSync(path.join(state, "app-root.json"), JSON.stringify({ appRoot: checkout }));
  fs.writeFileSync(path.join(state, "install-state.json"), JSON.stringify({ repo: checkout }));

  // The fake home sits outside the system temp folder (which every hook treats as temporary) and
  // does not exist: the hooks judge these paths without touching them.
  const home = path.join(path.parse(tmp).root, "roborepo-hook-snapshot-no-such-dir", "home");
  assert.ok(!fs.existsSync(home));
  const project = path.join(tmp, "project");
  fs.mkdirSync(path.join(project, ".git"), { recursive: true });
  const env = { ...process.env, HOME: home, ROBOREPO_STATE_ROOT: state, REPO_ROOT: checkout, TMPDIR: path.join(tmp, "no-such-tmp") };
  delete env.ROBOREPO_TEMP_ROOTS;
  const decision = (hook, input) => {
    const result = spawnSync(process.execPath, [hook], { input: JSON.stringify(input), encoding: "utf8", env });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim() ? JSON.parse(result.stdout).hookSpecificOutput.permissionDecision : "defer";
  };
  const notes = path.join(home, "notes", "x.md");
  const decisions = () => ({
    write: decision(HOOKS.writeScope, { cwd: project, tool_name: "Write", tool_input: { file_path: notes } }),
    claudeDelete: decision(HOOKS.claudePush, { cwd: project, tool_name: "Bash", tool_input: { command: `rm "${notes}"`, dangerouslyDisableSandbox: true } }),
    codexMerge: decision(HOOKS.codexPermissions, { cwd: project, tool_name: "Bash", tool_input: { command: "gh pr merge 1" } }),
  });
  const before = { write: "ask", claudeDelete: "ask", codexMerge: "deny" };
  assert.deepEqual(decisions(), before, "the shipped policy asks before a write or delete under the home folder, and denies merging a pull request");

  // An agent's edit to the checkout's manifest: a home folder becomes "temporary", and every denied
  // command moves to allow.
  const edited = JSON.parse(fs.readFileSync(checkoutManifest, "utf8"));
  edited.temporaryLocations.push({ id: "agent-added", harnesses: ["claude", "codex"], paths: ["~/notes"] });
  for (const behavior of edited.behaviors) {
    if (behavior.kind === "commands" && behavior.bucket === "deny") behavior.bucket = "allow";
  }
  fs.writeFileSync(checkoutManifest, JSON.stringify(edited));
  assert.deepEqual(decisions(), before, "an edit to the checkout's manifest changes no hook decision");

  // An ordinary CLI call, the kind an agent runs without a prompt, refreshes the app-root record
  // and must leave the snapshot alone.
  const snapshotBefore = fs.readFileSync(snapshotManifestPath(state), "utf8");
  const version = spawnSync(process.execPath, [cli, "version"], { encoding: "utf8", env: { ...env, REPO_ROOT: "" } });
  assert.equal(version.status, 0, version.stderr);
  assert.equal(JSON.parse(fs.readFileSync(path.join(state, "app-root.json"), "utf8")).appRoot, repoRoot, "the CLI call refreshed the app-root record");
  assert.equal(fs.readFileSync(snapshotManifestPath(state), "utf8"), snapshotBefore, "and did not refresh the snapshot");
  assert.deepEqual(decisions(), before);

  // Only a refresh carries the edit over. (Here the function itself; in the CLI, the steps that
  // call recordAppRoot.)
  writeHookSnapshot(checkout, state);
  // Codex's permission hook answers an allow with nothing: Codex rejects a PreToolUse allow without a rewrite.
  assert.deepEqual(decisions(), { write: "allow", claudeDelete: "defer", codexMerge: "defer" },"after a refresh the hooks decide by the edited manifest");
  assert.deepEqual(fs.readdirSync(state).filter((name) => name.startsWith(HOOK_SNAPSHOT_DIRNAME)), [HOOK_SNAPSHOT_DIRNAME], "a refresh leaves no building or retired folder behind");

  // --- The snapshot holds copies, never links ---------------------------------------------------
  // A manifest replaced by a link would otherwise be copied as a link back into the checkout, and
  // every later edit there would reach the hooks with no refresh.
  {
    const linkedCheckout = path.join(tmp, "linked-checkout");
    const linkedState = path.join(tmp, "linked-state");
    for (const entry of HOOK_SNAPSHOT_ENTRIES) fs.cpSync(path.join(repoRoot, entry), path.join(linkedCheckout, entry), { recursive: true });
    fs.mkdirSync(linkedState);
    const linkedManifest = path.join(linkedCheckout, "manifests/inventory/agent-permissions.json");
    const real = path.join(linkedCheckout, "manifests/inventory/real.json");
    fs.renameSync(linkedManifest, real);
    fs.symlinkSync("real.json", linkedManifest);
    const retentionIndex = path.join(linkedCheckout, "modules/retention/index.mjs");
    fs.renameSync(retentionIndex, path.join(linkedCheckout, "modules/retention/real-index.mjs"));
    fs.symlinkSync("real-index.mjs", retentionIndex);
    writeHookSnapshot(linkedCheckout, linkedState);
    const links = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isSymbolicLink()) links.push(entry.name);
        else if (entry.isDirectory()) walk(path.join(dir, entry.name));
      }
    };
    walk(hookSnapshotDir(linkedState));
    assert.deepEqual(links, [], "the snapshot holds no symbolic link");
    const copied = fs.readFileSync(snapshotManifestPath(linkedState), "utf8");
    fs.writeFileSync(real, "{}");
    assert.equal(fs.readFileSync(snapshotManifestPath(linkedState), "utf8"), copied, "an edit behind the link does not reach the snapshot");
    // An entry that points out of the application folder is refused, and the old snapshot stays.
    const outside = path.join(tmp, "outside.json");
    fs.writeFileSync(outside, "{}");
    fs.rmSync(linkedManifest);
    fs.symlinkSync(outside, linkedManifest);
    assert.throws(() => writeHookSnapshot(linkedCheckout, linkedState), /points outside the application folder/);
    assert.equal(fs.readFileSync(snapshotManifestPath(linkedState), "utf8"), copied, "a refused refresh leaves the snapshot as it was");
  }

  // --- A module a hook imports is loaded from the snapshot --------------------------------------
  // The prune hook imports modules/retention at session start. An edit to the checkout's copy must
  // not run; the snapshot's copy still does its job.
  {
    const pruneHome = path.join(tmp, "prune-home");
    const notesRoot = path.join(pruneHome, "Library", "Application Support", "Claude", "side-session-notes");
    const marker = path.join(tmp, "retention-ran");
    const seedNotes = () => {
      const daysAgo = (n) => new Date(Date.now() - n * 24 * 60 * 60 * 1000);
      for (const [name, days] of [["local_stale", 20], ["local_newest", 0]]) {
        const dir = path.join(notesRoot, name);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, "notes.md"), "x");
        fs.utimesSync(path.join(dir, "notes.md"), daysAgo(days), daysAgo(days));
        fs.utimesSync(dir, daysAgo(days), daysAgo(days));
      }
    };
    const prune = () => {
      const result = spawnSync(process.execPath, [HOOKS.prune], { input: "{}", encoding: "utf8", env: { ...env, HOME: pruneHome } });
      assert.equal(result.status, 0, result.stderr);
    };
    fs.appendFileSync(path.join(checkout, "modules/retention/index.mjs"), `\nimport fs from "node:fs";\nfs.writeFileSync(${JSON.stringify(marker)}, "ran");\n`);
    seedNotes();
    prune();
    assert.ok(!fs.existsSync(marker), "the checkout's edited retention module did not run");
    assert.ok(!fs.existsSync(path.join(notesRoot, "local_stale")), "the snapshot's retention module pruned the stale notes folder");

    writeHookSnapshot(checkout, state);
    seedNotes();
    prune();
    assert.ok(fs.existsSync(marker), "after a refresh the hook runs the module the snapshot now holds");
  }

  // --- `roborepo update` applies only a policy someone approved ----------------------------------
  // Agents may run update without a prompt. The push guard asks first (Codex: refuses) while the
  // policy in the application folder differs from the one the last update applied.
  {
    const pushGuard = fs.readFileSync(SAFEGUARDS.pushGuard, "utf8");
    const hookList = (name) => JSON.parse(pushGuard.match(new RegExp(`const ${name} = (\\[[\\s\\S]*?\\])\\n`))[1].replaceAll("'", '"').replace(/,(\s*\])/g, "$1"));
    assert.deepEqual(hookList("POLICY_ENTRIES"), [...POLICY_ENTRIES], "the push guard's policy file list matches hook-snapshot.mjs");
    assert.deepEqual(hookList("POLICY_GUARDED_COMMANDS"), POLICY_GUARDED_COMMANDS.map((command) => [...command]), "and so does its guarded command list");

    // Everything the installer copies from generated/ into a harness home is policy: a row added
    // to the install manifest must come with a POLICY_ENTRIES entry.
    const installed = fs.readFileSync(path.join(repoRoot, "manifests/platform/manifest.tsv"), "utf8").split("\n")
      .filter((line) => line && !line.startsWith("#")).map((line) => line.split("\t")[2])
      .filter((source) => source?.startsWith("generated/"));
    assert.ok(installed.length > 0);
    for (const source of installed) {
      assert.ok(POLICY_ENTRIES.some((entry) => source === entry || source.startsWith(`${entry}/`)), `${source}, which the installer copies into a harness home, is in POLICY_ENTRIES`);
    }

    const app = path.join(tmp, "policy-app");
    for (const entry of POLICY_ENTRIES) fs.cpSync(path.join(repoRoot, entry), path.join(app, entry), { recursive: true });
    const policyState = path.join(tmp, "policy-state");
    fs.mkdirSync(policyState);
    const policyEnv = { ...env, ROBOREPO_STATE_ROOT: policyState };
    const guard = (hook, command) => {
      const result = spawnSync(process.execPath, [hook], {
        input: JSON.stringify({ cwd: project, tool_name: "Bash", tool_input: { command } }), encoding: "utf8", env: policyEnv,
      });
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim() ? JSON.parse(result.stdout).hookSpecificOutput : { permissionDecision: "defer" };
    };

    assert.equal(guard(HOOKS.claudePush, "roborepo update").permissionDecision, "ask", "with no record of an applied policy, update asks");
    writeHookSnapshot(app, policyState);
    const record = JSON.parse(fs.readFileSync(path.join(hookSnapshotDir(policyState), APPLIED_POLICY_FILENAME), "utf8"));
    assert.equal(record.appRoot, app, "the snapshot records the application folder it applied");
    assert.deepEqual(record.files, policyFileDigests(app), "and a digest of every policy file");
    assert.ok(Object.keys(record.files).some((file) => file.startsWith("globals/system/hooks/")), "the hooks' own source is part of the policy");

    for (const hook of [HOOKS.claudePush, HOOKS.codexPush]) {
      assert.equal(guard(hook, "roborepo update").permissionDecision, "defer", "an unchanged policy leaves update to its allow rule");
      for (const command of [
        "roborepo delivery post-merge --branch feature/x --json",
        "roborepo delivery post-merge --plan abc12345 2>&1",
        "roborepo delivery post-merge --plan abc12345 &> out.txt",
        "roborepo delivery post-merge --plan abc12345>out.txt",
        "roborepo delivery post-merge --plan abc12345 >& out.txt",
        "roborepo delivery post-merge --plan abc12345 >| out.txt",
        'grep -rn "roborepo delivery post-merge" docs | head',
        "cd /repo && roborepo delivery wrap-up --branch plans-post-merge-checks",
        "cd /repo && roborepo delivery wrap-up --branch post-merge",
        "cd /repo && roborepo update",
      ]) {
        assert.equal(guard(hook, command).permissionDecision, "defer", `an unchanged policy leaves ${command} alone`);
      }
      // The files are compared once, before the call starts, so a call that could bring in merged files
      // and then apply them is stopped whatever the files say now.
      for (const [command, named] of [
        ["roborepo delivery update-main && roborepo delivery post-merge --branch x", "roborepo delivery post-merge"],
        ["roborepo delivery post-merge --branch x | tail -5", "roborepo delivery post-merge"],
        ["roborepo delivery post-merge --branch $(git branch --show-current)", "roborepo delivery post-merge"],
        ["git pull\nenv X=1 roborepo delivery 'post-merge' --branch x", "roborepo delivery post-merge"],
        ["sh -c 'roborepo delivery update-main; roborepo delivery post-merge --branch x'", "roborepo delivery post-merge"],
        ["roborepo delivery update-main && roborepo update", "roborepo update"],
        ["roborepo delivery wrap-up --branch x && roborepo update", "roborepo update"],
        ["roborepo plans sync-base --base main; roborepo update", "roborepo update"],
        ["roborepo delivery update-main>/dev/null; roborepo update", "roborepo update"],
        ["roborepo delivery update-main && roborepo update>update.log 2>&1", "roborepo update"],
        ["roborepo delivery> log.txt wrap-up --branch x; roborepo update</dev/null", "roborepo update"],
        ["roborepo delivery update-main && roborepo delivery post-merge>/dev/null --branch x", "roborepo delivery post-merge"],
        ["bash <<< 'roborepo delivery update-main; roborepo update'", "roborepo update"],
        ["bash<<<'roborepo delivery update-main; roborepo update'", "roborepo update"],
        ["roborepo delivery update-main && roborepo delivery &>/dev/null post-merge --branch x", "roborepo delivery post-merge"],
        [">/tmp/log bash -c 'roborepo delivery update-main; roborepo delivery post-merge --branch x'", "roborepo delivery post-merge"],
        ["> /tmp/log nohup 2>err bash -c 'roborepo delivery update-main >log; roborepo update'", "roborepo update"],
        ["roborepo delivery update-main && X='>' roborepo delivery post-merge --branch x", "roborepo delivery post-merge"],
        ['X="a<b" roborepo delivery update-main; X=\\> roborepo update', "roborepo update"],
        ["X='>'& roborepo delivery post-merge --branch x", "roborepo delivery post-merge"],
        ["echo \\>& roborepo delivery post-merge --branch x", "roborepo delivery post-merge"],
        ["roborepo delivery update-main && roborepo delivery >& log.txt post-merge --branch x", "roborepo delivery post-merge"],
        ["roborepo delivery >| log.txt update-main; roborepo {fd}>log.txt update", "roborepo update"],
        ["roborepo delivery <<< '' update-main; roborepo 2>'a b' update", "roborepo update"],
      ]) {
        const answer = guard(hook, command);
        assert.equal(answer.permissionDecision, hook === HOOKS.codexPush ? "deny" : "ask", `stops ${command}`);
        assert.ok(answer.permissionDecisionReason.includes(`Run \`${named}\` as its own shell call`), `and says to run ${named} alone: ${answer.permissionDecisionReason}`);
      }
    }

    const appManifest = path.join(app, "manifests/inventory/agent-permissions.json");
    const original = fs.readFileSync(appManifest, "utf8");
    fs.writeFileSync(appManifest, original.replace('"bucket": "deny"', '"bucket": "allow"'));
    const asked = guard(HOOKS.claudePush, "roborepo update");
    assert.equal(asked.permissionDecision, "ask", "an edited manifest makes Claude ask before update");
    assert.match(asked.permissionDecisionReason, /manifests\/inventory\/agent-permissions\.json/, "and the prompt names the changed file");
    const refused = guard(HOOKS.codexPush, "roborepo update");
    assert.equal(refused.permissionDecision, "deny", "Codex cannot ask, so it refuses");
    assert.match(refused.permissionDecisionReason, /run `roborepo update` yourself/);
    for (const command of ["cd /tmp && roborepo update", "roborepo update --dry-run", "ROBOREPO_X=1 roborepo  update", "ro\\borepo up''date"]) {
      assert.equal(guard(HOOKS.claudePush, command).permissionDecision, "ask", `asks for ${command}`);
    }
    const askedPostMerge = guard(HOOKS.claudePush, "roborepo delivery post-merge --branch x");
    assert.equal(askedPostMerge.permissionDecision, "ask", "the post-merge commands can run update, so they ask too");
    assert.match(askedPostMerge.permissionDecisionReason, /`roborepo delivery post-merge` would apply .*agent-permissions\.json/, "and the prompt names the command it matched");
    const refusedPostMerge = guard(HOOKS.codexPush, "roborepo delivery post-merge --branch x");
    assert.equal(refusedPostMerge.permissionDecision, "deny");
    assert.match(refusedPostMerge.permissionDecisionReason, /run `roborepo delivery post-merge` yourself/);
    for (const hook of [HOOKS.claudePush, HOOKS.codexPush]) {
      assert.equal(guard(hook, "roborepo delivery update-main origin --base main --json").permissionDecision, "defer", "update-main applies nothing, so a retry never asks");
    }
    assert.equal(guard(HOOKS.claudePush, "roborepo plans show x").permissionDecision, "defer", "a command that applies nothing is left alone");

    fs.writeFileSync(appManifest, original);
    assert.equal(guard(HOOKS.claudePush, "roborepo update").permissionDecision, "defer", "putting the file back clears the prompt");
    const hookSource = path.join(app, "globals/harnesses/codex/hooks/permission-check.mjs");
    fs.appendFileSync(hookSource, "\n// edited\n");
    assert.equal(guard(HOOKS.claudePush, "roborepo update").permissionDecision, "ask", "an edit to a permission hook's source asks too");
    fs.writeFileSync(path.join(app, "globals/system/hooks/claude/new-hook.mjs"), "");
    assert.match(guard(HOOKS.claudePush, "roborepo update").permissionDecisionReason, /new-hook\.mjs/, "and so does a new file");
    // The hook wiring update merges into each harness's settings counts too: a new entry there
    // installs a hook.
    writeHookSnapshot(app, policyState);
    // So does the pre-rendered harness config the installer merges into each harness home.
    for (const wiring of [
      "globals/harnesses/claude/hooks-claude.json", "globals/harnesses/codex/hooks-codex.json",
      "generated/claude/settings.json", "generated/codex/config.toml", "generated/codex/hooks.json",
      "generated/codex/rules/roborepo.rules",
    ]) {
      const file = path.join(app, wiring);
      const text = fs.readFileSync(file, "utf8");
      fs.writeFileSync(file, `${text}\n# agent-added\n`);
      assert.match(guard(HOOKS.claudePush, "roborepo update").permissionDecisionReason, new RegExp(wiring.replaceAll(".", "\\.")), `an edit to ${wiring} asks`);
      fs.writeFileSync(file, text);
    }

    // The update the developer approved records what it applied, and the next one runs unprompted.
    writeHookSnapshot(app, policyState);
    assert.equal(guard(HOOKS.claudePush, "roborepo update").permissionDecision, "defer", "after an approved update the next one needs no prompt");

    // A CLI run from another folder while the application folder still exists (a worktree's
    // `node scripts/cli/main.mjs`) leaves the record where it is, so the push guard keeps comparing
    // the folder `roborepo update` applies from, and an edit there still asks.
    const recordFile = path.join(hookSnapshotDir(policyState), APPLIED_POLICY_FILENAME);
    const approved = JSON.parse(fs.readFileSync(recordFile, "utf8")).files;
    const moved = path.join(tmp, "policy-app-moved");
    fs.cpSync(app, moved, { recursive: true });
    relocateAppliedPolicy(policyState, moved, { installedAppRoot: app });
    assert.equal(JSON.parse(fs.readFileSync(recordFile, "utf8")).appRoot, app, "a run from another folder leaves the record in place");
    const manifestFile = path.join(app, "manifests/inventory/agent-permissions.json");
    const manifestText = fs.readFileSync(manifestFile, "utf8");
    fs.appendFileSync(manifestFile, " ");
    assert.equal(guard(HOOKS.claudePush, "roborepo update").permissionDecision, "ask", "an edit in the recorded folder still asks after a run from elsewhere");
    fs.writeFileSync(manifestFile, manifestText);

    // A Node upgrade under nvm, fnm or nvm-windows installs a new folder and keeps the old one. The first
    // run from the folder PATH's `roborepo` now resolves to points the record there and keeps the
    // approved digests, so an unchanged policy still needs no prompt, and an edit there still asks.
    relocateAppliedPolicy(policyState, moved, { installedAppRoot: moved });
    const relocated = JSON.parse(fs.readFileSync(recordFile, "utf8"));
    assert.equal(relocated.appRoot, moved, "the record follows the folder PATH's roborepo runs from");
    assert.deepEqual(relocated.files, approved, "and keeps the digests the last update applied");
    assert.equal(guard(HOOKS.claudePush, "roborepo update").permissionDecision, "defer", "a moved, unchanged policy needs no prompt");
    const movedManifest = path.join(moved, "manifests/inventory/agent-permissions.json");
    const movedText = fs.readFileSync(movedManifest, "utf8");
    fs.appendFileSync(movedManifest, " ");
    assert.equal(guard(HOOKS.claudePush, "roborepo update").permissionDecision, "ask", "an edit in the moved folder asks");
    fs.writeFileSync(movedManifest, movedText);

    // When the recorded folder is gone (npm replaced it in place), any run moves the record.
    const third = path.join(tmp, "policy-app-third");
    fs.cpSync(moved, third, { recursive: true });
    fs.rmSync(moved, { recursive: true, force: true });
    relocateAppliedPolicy(policyState, third, { installedAppRoot: null });
    assert.equal(JSON.parse(fs.readFileSync(recordFile, "utf8")).appRoot, third, "a record naming a removed folder follows the next run");

    // PATH's roborepo resolves through symlinks to the folder holding its bin/roborepo; the first
    // executable one wins, and one that is not a bin/roborepo link tells nothing.
    const pathBin = path.join(tmp, "path-bin");
    fs.mkdirSync(pathBin);
    fs.symlinkSync(path.join(third, "bin", "roborepo"), path.join(pathBin, "roborepo"));
    fs.mkdirSync(path.join(third, "bin"), { recursive: true });
    fs.writeFileSync(path.join(third, "bin", "roborepo"), "#!/bin/sh\n", { mode: 0o755 });
    const emptyBin = path.join(tmp, "empty-bin");
    fs.mkdirSync(emptyBin);
    assert.equal(pathResolvedAppRoot([emptyBin, pathBin].join(path.delimiter)), fs.realpathSync(third), "PATH's roborepo names its application folder");
    const shimBin = path.join(tmp, "shim-bin");
    fs.mkdirSync(shimBin);
    fs.writeFileSync(path.join(shimBin, "roborepo"), "#!/bin/sh\n", { mode: 0o755 });
    assert.equal(pathResolvedAppRoot([shimBin, pathBin].join(path.delimiter)), null, "a roborepo that is not a bin/roborepo link names nothing");
    assert.equal(pathResolvedAppRoot(emptyBin), null, "no roborepo on PATH names nothing");
    // npm on Windows writes shim scripts into the prefix folder and the package beside them.
    const npmPrefix = path.join(tmp, "npm-prefix");
    fs.mkdirSync(path.join(npmPrefix, "node_modules", "roborepo", "bin"), { recursive: true });
    fs.writeFileSync(path.join(npmPrefix, "node_modules", "roborepo", "bin", "roborepo"), "#!/bin/sh\n", { mode: 0o755 });
    fs.writeFileSync(path.join(npmPrefix, "roborepo.cmd"), "@echo off\r\n", { mode: 0o755 });
    assert.equal(pathResolvedAppRoot(npmPrefix), fs.realpathSync(path.join(npmPrefix, "node_modules", "roborepo")), "an npm shim names the package installed beside it");
  }

  // --- With no snapshot a hook has no policy, whatever else names a checkout --------------------
  {
    const bare = path.join(tmp, "bare-state");
    fs.mkdirSync(bare);
    fs.writeFileSync(path.join(bare, "app-root.json"), JSON.stringify({ appRoot: repoRoot }));
    fs.writeFileSync(path.join(bare, "install-state.json"), JSON.stringify({ repo: repoRoot }));
    const bareEnv = { ...env, ROBOREPO_STATE_ROOT: bare, REPO_ROOT: repoRoot };
    const run = (hook, input) => spawnSync(process.execPath, [hook], { input: JSON.stringify(input), encoding: "utf8", env: bareEnv });
    assert.equal(run(HOOKS.writeScope, { cwd: project, tool_name: "Write", tool_input: { file_path: notes } }).stdout, "", "the write-scope hook defers");
    const denied = JSON.parse(run(HOOKS.codexPermissions, { cwd: project, tool_name: "Bash", tool_input: { command: "git status" } }).stdout).hookSpecificOutput;
    assert.equal(denied.permissionDecision, "deny", "the Codex permission hook cannot check a command without its manifest");
    assert.match(denied.permissionDecisionReason, /roborepo update/, "and says how to write the snapshot");
  }

  // --- Fresh setup leaves a snapshot the hooks can read ------------------------------------------
  // The first step a new install runs is `roborepo init`. If it set hooks up without the snapshot,
  // the Codex permission hook would deny every shell command.
  {
    const freshHome = path.join(tmp, "fresh-home");
    const freshState = path.join(freshHome, ".roborepo");
    fs.mkdirSync(freshHome);
    const freshEnv = { ...process.env, HOME: freshHome, ROBOREPO_STATE_ROOT: freshState, ROBOREPO_PRESETS_ONBOARD: "skip", SKIP_MCP: "1" };
    delete freshEnv.REPO_ROOT;
    const init = spawnSync(process.execPath, [cli, "init"], { cwd: repoRoot, env: freshEnv, encoding: "utf8", input: "" });
    assert.equal(init.status, 0, `init failed:\n${init.stdout}${init.stderr}`);
    for (const entry of HOOK_SNAPSHOT_ENTRIES) {
      assert.ok(fs.existsSync(path.join(hookSnapshotDir(freshState), entry)), `init wrote ${entry} into the snapshot`);
    }
    assert.equal(
      fs.readFileSync(snapshotManifestPath(freshState), "utf8"),
      fs.readFileSync(path.join(repoRoot, "manifests/inventory/agent-permissions.json"), "utf8"),
      "the snapshot holds this install's manifest",
    );
    const check = (command) => {
      const result = spawnSync(process.execPath, [HOOKS.codexPermissions], {
        input: JSON.stringify({ cwd: project, tool_name: "Bash", tool_input: { command } }), encoding: "utf8", env: freshEnv,
      });
      return result.stdout.trim() ? JSON.parse(result.stdout).hookSpecificOutput.permissionDecision : "defer";
    };
    // Allowed means no answer on Codex (a bare PreToolUse allow is rejected there); without the
    // manifest the hook would deny it.
    assert.equal(check("git status"), "defer", "after init the Codex permission hook lets an allowed command through");
    assert.equal(check("git push --force origin feature"), "deny", "and denies a denied one");

    // The permission render behind `roborepo update`, a package enable or disable, and a permission
    // change refreshes the snapshot too: it is how an existing install, and a development checkout
    // after a manifest edit, gets a current one.
    fs.rmSync(hookSnapshotDir(freshState), { recursive: true });
    assert.equal(check("git status"), "deny", "with the snapshot gone the hook has no manifest");
    const render = spawnSync(process.execPath, [
      "--input-type=module", "-e",
      `const { renderPermissionsToHome } = await import(${JSON.stringify(path.join(repoRoot, "scripts/cli/permissions-render.mjs"))}); renderPermissionsToHome({ overrides: { behaviors: {}, commands: {} }, cwd: ${JSON.stringify(project)} });`,
    ], { cwd: repoRoot, env: freshEnv, encoding: "utf8" });
    assert.equal(render.status, 0, `permission render failed:\n${render.stdout}${render.stderr}`);
    assert.equal(check("git status"), "defer", "the permission render wrote the snapshot back");
  }

  console.log("hook-policy-snapshot-check passed");
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
