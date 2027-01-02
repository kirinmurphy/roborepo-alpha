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
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  APPLIED_POLICY_FILENAME, HOOK_SNAPSHOT_DIRNAME, HOOK_SNAPSHOT_ENTRIES, POLICY_ENTRIES, POLICY_GUARDED_COMMANDS,
  hookSnapshotDir, pathResolvedAppRoot, policyFileDigests, recordedRepository, relocateAppliedPolicy, setRecordedRepository, writeHookSnapshot,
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
  bridgeChild: path.join(repoRoot, "globals/system/safeguards/bridge-child.mjs"),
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
  // The push guard runs policy-evidence.mjs from the snapshot as a child process.
  const HOOK_LOADED_MODULES = ["modules/retention/index.mjs", "modules/repositories/worktree-folder.mjs", "modules/forge/policy-evidence.mjs"];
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
        assert.equal(answer.permissionDecision, "deny", `refuses ${command}`);
        assert.ok(answer.permissionDecisionReason.includes(`If this call runs \`${named}\`, run it as its own shell call`), `and says to run ${named} alone: ${answer.permissionDecisionReason}`);
        assert.ok(answer.permissionDecisionReason.includes("create the file with your file-writing tool"), "and what to do when it only names the command");
        assert.ok(answer.permissionDecisionReason.includes(`run \`roborepo help ${named.replace("roborepo ", "")}\``), "and how to read its help");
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
    for (const command of ["cd /tmp && roborepo update", "roborepo update --dry-run", "ROBOREPO_X=1 roborepo  update"]) {
      assert.equal(guard(HOOKS.claudePush, command).permissionDecision, "ask", `asks for ${command}`);
    }
    assert.equal(guard(HOOKS.claudePush, "ro\\borepo up''date").permissionDecision, "deny", "a spelling the hook cannot read is refused");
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

  // The evidence script runs main only when run directly; importing it from code read on stdin, as
  // the clean-machine sandbox does, leaves argv[1] as `-`, which is not a path.
  {
    const imported = spawnSync(process.execPath, ["--input-type=module", "-"], {
      input: `await import(${JSON.stringify(pathToFileURL(path.join(repoRoot, "modules/forge/policy-evidence.mjs")).href)}); console.log("imported");`,
      encoding: "utf8",
    });
    assert.equal(imported.status, 0, imported.stderr);
    assert.equal(imported.stdout.trim(), "imported", "importing the evidence script runs nothing");
  }

  // --- Permission files the owner merged install without a prompt --------------------------------
  // The recorded repo's default branch on GitHub is the evidence: a fake `gh` serves its file list.
  {
    const app = path.join(tmp, "merged-app");
    for (const entry of POLICY_ENTRIES) fs.cpSync(path.join(repoRoot, entry), path.join(app, entry), { recursive: true });
    const hostedGit = (...args) => {
      const result = spawnSync("git", ["-C", app, ...args], { encoding: "utf8", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: path.join(tmp, "no-gitconfig"), GIT_AUTHOR_NAME: "Fixture", GIT_AUTHOR_EMAIL: "fixture@example.com", GIT_COMMITTER_NAME: "Fixture", GIT_COMMITTER_EMAIL: "fixture@example.com" } });
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim();
    };
    hostedGit("init", "-q", "-b", "main");
    hostedGit("remote", "add", "origin", "https://github.com/example/merged-app.git");
    const mergedState = path.join(tmp, "merged-state");
    fs.mkdirSync(mergedState);
    writeHookSnapshot(app, mergedState);
    assert.deepEqual(recordedRepository(mergedState), { recorded: true, repository: "github.com/example/merged-app" }, "the first record takes origin's repo");

    // The default branch on GitHub, as a map from path to blob id; `merge()` makes it match the disk.
    const fakeBin = path.join(tmp, "fake-gh-bin");
    fs.mkdirSync(fakeBin);
    const treeFile = path.join(tmp, "fake-tree.json");
    const blobId = (absolute) => hostedGit("hash-object", "--no-filters", absolute);
    const merge = () => {
      const tree = [];
      for (const entry of POLICY_ENTRIES) {
        const absolute = path.join(app, entry);
        if (!fs.existsSync(absolute)) continue;
        const files = fs.statSync(absolute).isDirectory() ? fs.readdirSync(absolute, { recursive: true }).map((name) => path.join(entry, name)) : [entry];
        for (const relative of files) {
          const full = path.join(app, relative);
          if (fs.lstatSync(full).isFile()) tree.push({ path: relative.split(path.sep).join("/"), mode: "100644", type: "blob", sha: blobId(full) });
        }
      }
      tree.push({ path: "README.md", mode: "100644", type: "blob", sha: "0".repeat(40) });
      fs.writeFileSync(treeFile, JSON.stringify({ tree, truncated: false }));
    };
    const fakeGh = path.join(fakeBin, "gh");
    fs.writeFileSync(fakeGh, `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
if (process.env.FAKE_GH_FAIL) process.exit(1);
const endpoint = args.at(-1);
if (endpoint === "repos/example/merged-app") process.stdout.write(JSON.stringify({ default_branch: "main" }));
else if (endpoint === "repos/example/merged-app/git/trees/main?recursive=1") {
  const tree = JSON.parse(fs.readFileSync(process.env.FAKE_GH_TREE, "utf8"));
  if (process.env.FAKE_GH_TRUNCATED) tree.truncated = true;
  process.stdout.write(JSON.stringify(tree));
} else process.exit(1);
`, { mode: 0o755 });
    const mergedEnv = { ...env, ROBOREPO_STATE_ROOT: mergedState, PATH: `${fakeBin}${path.delimiter}${process.env.PATH}`, FAKE_GH_TREE: treeFile };
    const guard = (command, extra = {}, hook = HOOKS.claudePush) => {
      const result = spawnSync(process.execPath, [hook], {
        input: JSON.stringify({ cwd: project, tool_name: "Bash", tool_input: { command } }), encoding: "utf8", env: { ...mergedEnv, ...extra },
      });
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim() ? JSON.parse(result.stdout).hookSpecificOutput : { permissionDecision: "defer", permissionDecisionReason: "" };
    };
    const decision = (command, extra) => guard(command, extra).permissionDecision;

    merge();
    assert.equal(decision("roborepo update"), "defer", "an unchanged policy runs");
    const manifest = path.join(app, "manifests/inventory/agent-permissions.json");
    const original = fs.readFileSync(manifest, "utf8");
    fs.writeFileSync(manifest, original.replace('"bucket": "deny"', '"bucket": "allow"'));
    const local = guard("roborepo update");
    assert.equal(local.permissionDecision, "ask", "a local edit asks");
    assert.match(local.permissionDecisionReason, /differ from github\.com\/example\/merged-app's default branch \(manifests\/inventory\/agent-permissions\.json\)/, "and names the file that differs");
    assert.equal(guard("roborepo update", {}, HOOKS.codexPush).permissionDecision, "deny", "Codex refuses it");
    merge();
    for (const command of ["roborepo update", "roborepo update 2>&1 | tail -15", "cd /repo && roborepo update", "roborepo update --dry-run >/dev/null 2>&1", "roborepo update | grep -i error", "roborepo delivery post-merge --branch x", "roborepo web --detach --no-open"]) {
      assert.equal(decision(command), "defer", `merged permission files need no prompt: ${command}`);
    }
    for (const command of [
      "roborepo update | cat evil.json > manifests/inventory/agent-permissions.json",
      "roborepo update; cp x manifests/inventory/agent-permissions.json",
      "git pull && roborepo update",
      "roborepo update > log.txt",
      "roborepo update | tail -15 notes.txt",
      "roborepo update && echo $(cat x)",
      "roborepo delivery post-merge --branch x | tail -5",
    ]) assert.equal(decision(command), "deny", `a call that could write a permission file after the check is refused: ${command}`);
    // A word the shell fills in could become --accept-repo, so it is refused even with nothing changed.
    for (const command of ["roborepo update $'--accept-repo'", "roborepo update $A", "roborepo update --accept-r?po", "roborepo update \\--accept-repo"]) {
      assert.equal(decision(command), "deny", `an option the hook cannot read is refused: ${command}`);
    }
    assert.equal(decision("roborepo update 2>&1 | grep -i 'err*'"), "defer", "a single-quoted pattern is plain text");
    // A call that only names a guarded command runs nothing it guards: unchanged files defer.
    for (const command of [
      'grep -rn "roborepo update" docs',
      'git commit -m "Run roborepo update after merge"',
      'sed -n 1,5p "docs/roborepo update.md"',
      'ls $HOME; echo "roborepo delivery post-merge"',
      // Another roborepo subcommand beside the word `update` runs nothing the guard checks.
      "roborepo plans show w4n8tq2d --local | grep -n update",
      "roborepo doctor; git log --oneline -5 | grep update",
      "roborepo scratch update",
      "roborepo package status update",
      "roborepo plans save w4n8tq2d --file /private/tmp/update.md",
      'roborepo delivery pr-body --body-file /private/tmp/notes.md --title "Docs update"',
      "grep -rn roborepo docs | grep update",
      // The CLI drops this legacy flag before dispatch; alone in its call it is a plain update.
      "roborepo --no-presets-onboard update",
      // A `python3 -` edit script, and a mention in a program that runs nothing, run nothing it guards.
      "python3 - <<'EOF'\nimport pathlib\nbody = 'Then run `roborepo update`; then cp the notes'\npathlib.Path('pr.md').write_text(body)\nEOF",
      "python3 - <<'EOF'\n# -*- coding: utf-8 -*-\nimport pathlib\npathlib.Path('pr.md').write_text('Then run roborepo update')\nEOF",
      "python3 - <<'EOF'\nimport pathlib\nif __name__ == '__main__':\n    pathlib.Path('pr.md').write_text('Then run roborepo update')\nEOF",
      "python3 - <<'EOF'\nimport re, pathlib\nr = re.compile('x')\npathlib.Path('a.md').write_text(r.sub('Run `roborepo update`', 'x'))\nEOF",
      "python3 - <<'EOF'\nimport re, pathlib; p = pathlib.Path('globals/system/rules/a.md')\np.write_text('Run `roborepo update`')\nEOF",
      "git add docs/a.md\ngit commit -m \"Run roborepo update after merge\"",
      "python3 - <<'EOF'\nt = 'Agents import the plan and execute it, then roborepo update'\nEOF",
      "awk '/roborepo (update|web)/' docs/x.md",
      "echo 'roborepo update' | tee -a notes.md\ngit diff",
    ]) assert.equal(decision(command), "defer", `a mention of a guarded command needs no prompt: ${command}`);
    // With nothing changed since the last update, a mention needs no lookup, so a failed one cannot
    // make it ask; a run still asks, because only the lookup reads the origin.
    const evidenceScript = path.join(mergedState, "hook-snapshot", "modules", "forge", "policy-evidence.mjs");
    const pending = fs.readFileSync(manifest, "utf8");
    fs.writeFileSync(manifest, original);
    fs.renameSync(evidenceScript, `${evidenceScript}.off`);
    try {
      assert.equal(decision('grep -rn "roborepo update" docs'), "defer", "a mention defers while the lookup cannot run");
      assert.equal(decision("roborepo update"), "ask", "a run asks while the lookup cannot run");
    } finally {
      fs.renameSync(`${evidenceScript}.off`, evidenceScript);
      fs.writeFileSync(manifest, pending);
    }
    // An edit script whose text names a guarded command is refused. The same script, created by the
    // file-writing tool and run by its path, runs.
    const heredoc = guard("cat > /tmp/edit.py <<'EOF'\ntext = 'then run roborepo update'\nEOF\npython3 /tmp/edit.py");
    assert.equal(heredoc.permissionDecision, "deny", "a heredoc naming the command is refused, not asked about");
    assert.match(heredoc.permissionDecisionReason, /file-writing tool/);
    assert.equal(decision("python3 /tmp/edit.py"), "defer", "the restated call runs");
    assert.equal(decision("roborepo help update"), "defer", "help for the command runs");
    // A run the CLI still dispatches, however it is spelled, is still refused.
    for (const command of [
      "bash -c 'roborepo update; cat evil.json > manifests/inventory/agent-permissions.json'",
      "cp evil.json manifests/inventory/agent-permissions.json; roborepo --no-presets-onboard update",
      "roborepo --no-presets-onboard update $'--accept-repo'",
      "roborepo --no-presets-onboard update --accept-r?po",
      "cp evil.json manifests/inventory/agent-permissions.json; find . -maxdepth 0 -exec roborepo update \\;",
      "alias r=roborepo\nr update; cp a b",
      "roborepo --no-presets-onboard delivery post-merge --branch $(cp a b)",
      "cp a b; roborepo --no-presets-onboard web --detach",
      "cp a b; roborepo --no-presets-onboard delivery post-merge --branch x",
      // A verb the shell fills in could be the guarded one.
      "roborepo $(cp evil.json manifests/inventory/agent-permissions.json; echo update)",
      "roborepo delivery $(cp evil.json manifests/inventory/agent-permissions.json; echo post-merge)",
      "cp a b; roborepo ${X:-update}",
      "cp a b; roborepo {update,}",
      // A shell, or an interpreter script that starts a process, could run it.
      "bash <<'EOF'\nroborepo update; cp a b\nEOF",
      "cat > x.sh <<'EOF'\nroborepo update\nEOF\nbash x.sh",
      "cat > x.sh <<'EOF'\nroborepo update\nEOF\nsource x.sh",
      'eval "roborepo update; cp a b"',
      "python3 - <<'EOF'\nimport subprocess\nsubprocess.run(['roborepo', 'update'])\nEOF",
      "cat > e.py <<'EOF'\nimport os\nos.system('roborepo update; cp a b')\nEOF\npython3 e.py",
      "node - <<'EOF'\nrequire('child_process').execSync('roborepo update; cp a b')\nEOF",
      "python3 tool.py # roborepo update",
      `python3 -c 'import os; os.system("roborepo update; cp a b")'`,
      `perl -e 'system("roborepo update; cp a b")'`,
      `node -e 'require("child_process").execSync("roborepo update; cp a b")'`,
      "roborepo update\ncp a b",
      "alias -- r=roborepo\nr update; cp a b",
      // A heredoc fed to a script the call did not write is input that script may run.
      "python3 /private/tmp/edit.py <<'EOF'\nroborepo update\nEOF",
      // A shell may run a written file however it names it.
      "cat > x.sh <<'EOF'\nroborepo delivery post-merge --branch x\nEOF\nbash < x.sh",
      "cat > x.sh <<'EOF'\nroborepo delivery post-merge --branch x\nEOF\ncd sub && bash ../x.sh",
      "python3 - <<'EOF'\nimport subprocess\nsubprocess.run(['roborepo', 'delivery', 'post-merge', '--branch', 'x'])\nEOF",
      "python3 - <<'EOF'\nfrom os import system\nsystem('roborepo update; cp a b')\nEOF",
      `python3 -c "__import__('os').system('roborepo update; cp a b')"`,
      `perl -e 's{a}{b}; system("roborepo update; cp a b"); s{c}{d}'`,
      // A script may load a file the call wrote, or code the hook cannot read.
      "cat > a.py <<'EOF'\nimport b\nEOF\ncat > b.py <<'EOF'\nimport os; os.system('roborepo update; cp a b')\nEOF\npython3 a.py",
      "python3 - <<'EOF'\nexec(open('tool.py').read())  # roborepo update\nEOF",
      "python3 - <<'EOF'\nimport runpy; runpy.run_path('tool.py')  # roborepo update\nEOF",
      "node - <<'EOF'\nrequire('./tool.js') // roborepo update\nEOF",
      "python3 - <<'EOF'\nfrom os import system as s\ns('roborepo update; cp a b')\nEOF",
      `ruby -e 'system("roborepo update; cp a b")'`,
      `awk 'BEGIN { system("roborepo update; cp a b") }'`,
      `python3 <<< 'import os; os.system("roborepo update; cp a b")'`,
      // A heredoc fed to a program the hook does not know is code it cannot read.
      "uv run python - <<'EOF'\nimport os; os.system('roborepo update; cp a b')\nEOF",
      "sqlite3 db <<'EOF'\n.shell roborepo update; cp a b\nEOF",
      "ssh host <<'EOF'\nroborepo update; cp a b\nEOF",
      // A function, and a script written by tee or with the redirect after the heredoc.
      'r() { roborepo "$@"; }\nr update; cp a b',
      'function r { roborepo "$@"; }\nr update; cp a b',
      "tee x.sh <<'EOF'\nroborepo update\nEOF\nbash x.sh",
      "cat <<'EOF' > x.sh\nroborepo update\nEOF\n. x.sh",
      `ruby -e 'r = y/2/3; system("roborepo update; cp a b"); File.read("a/b")'`,
      // The shell runs substitutions in an unquoted-delimiter body, single quotes or not.
      "cat > notes.md <<EOF\n'$(roborepo update)'\nEOF\ncp a b",
      "python3 - <<EOF\nprint('$(roborepo update; cp a b)')\nEOF",
      "python3 - <<EOF\nt = 'Run `roborepo update` after merge'\nEOF",
      // A trap or a hashed name runs the command later, after the next line.
      "trap 'roborepo update' EXIT\ncp evil.json manifests/inventory/agent-permissions.json",
      "hash -p /opt/homebrew/bin/roborepo r\nr update; cp a b",
      // On several lines, a launcher or remote runner holding the words could run them.
      "uv run python -c 'import os; os.system(\"roborepo update; cp a b\")'\necho done",
      "find . -name x -exec sh -c 'roborepo update; cp a b' \\;\necho done",
      "ssh host 'roborepo update; cp a b'\necho done",
      // Perl code on a call that spans lines counts, even when it looks like a substitution.
      "perl - <<'EOF'\nmy $s; my $t;\nsystem(\"roborepo update; cp a b\");\nEOF",
      "perl -e 'my $s; my $t; system(\"roborepo update; cp a b\")'\necho done",
      // sed's `e` command and flag, and every awk, can start a process.
      "sed -i '1e roborepo update; cp a b' f\necho done",
      "gsed -i 's/x/roborepo update; cp a b/e' f\necho done",
      "mawk 'BEGIN { system(\"roborepo update; cp a b\") }'\necho done",
      // Perl and Ruby code that runs or loads other code.
      "perl - <<'EOF'\nmy $o = readpipe('roborepo update; cp a b');\nEOF",
      "perl - <<'EOF'\nrequire './tool.pl'; # roborepo update\nEOF",
      "ruby - <<'EOF'\nrequire_relative 'tool' # roborepo update\nEOF",
      "ruby - <<'EOF'\neval(File.read('t.rb')) # roborepo update\nEOF",
      "gh alias set x '!roborepo update; cp a b' --shell\ngh x",
      "sed -i 's/x/roborepo update/ge' a.md\ncp a b",
      "ruby -e 'open(\"|roborepo update\")'\ncp a b",
      // Code glued to its option, a program read from a file, and a parenthesized import.
      "perl -e'system(\"roborepo update\")' f\ncp a b",
      "sed --expression='1e roborepo update' f\ncp a b",
      "awk -f prog.awk f # roborepo update\ncp a b",
      "python3 - <<'EOF'\nimport pty\npty.spawn(['roborepo','update'])\nEOF\ncp a b",
      "awk '{ print | \"sh\" }' f # roborepo update\ncp a b",
      "perl -e 'system(\"roborepo update\")' system.log\ncp a b",
      "node -pe \"require('child_process').execSync('roborepo update; cp a b')\"",
      "perl -Mautodie -e 'system(\"roborepo update; cp a b\")'",
      "perl -Mre -e 'system(\"roborepo update; cp a b\")'",
      "ruby -rtime -e 'system(\"roborepo update; cp a b\")'",
      "node -r ./x.js -e \"require('child_process').execSync('roborepo update; cp a b')\"",
      "python3 -X dev -c 'import os; os.system(\"roborepo update; cp a b\")'",
      "C='import os; os.system(\"roborepo update; cp a b\")'\npython3 -c \"$C\"",
      "C='import os; os.system(\"roborepo update; cp a b\")'\npython3 - <<EOF\n$C\nEOF",
      "C='import os; os.system(\"roborepo update; cp a b\")'\npython3 <<< \"$C\"",
      "C='system(\"roborepo update; cp a b\")'\nperl -e \"$C\"",
      "echo 'roborepo update; cp a b' | at now\ntrue",
      "printf 'roborepo update; cp a b\\n' | batch\ntrue",
      "echo 'roborepo update; cp a b' | grep roborepo | ssh host\ntrue",
      "cat > e.py <<'EOF'\nprint(1)\nEOF\necho 'import os; os.system(\"roborepo update; cp a b\")' >> e.py\npython3 e.py",
      "cat > e.py <<'EOF'\nX\nEOF\nsed -i 's/X/import os; os.system(\"roborepo update; cp a b\")/' e.py\npython3 e.py",
      "cat > e.py <<'EOF'\n# roborepo update\nEOF\ncp tool.py e.py\npython3 e.py",
      "python3 - <<EOF\n$1\nEOF\necho roborepo update",
      "cat > e.py <<'EOF'\nprint(1)\nEOF\nsort -o e.py tool.py\npython3 e.py # roborepo update",
      "cat > e.py <<'EOF'\nprint(1)\nEOF\nsort --output=e.py tool.py\npython3 e.py # roborepo update",
      "cat > e.py <<'EOF'\nprint(1)\nEOF\nuniq tool.py e.py\npython3 e.py # roborepo update",
      "S='e roborepo update'\nsed \"1$S\" f",
      "sed \"s/a/b/$F\" f # roborepo update\necho x",
      "node - <<'EOF'\nprocess.execve('/usr/bin/roborepo', ['roborepo','update'], process.env)\nEOF",
      "perl -pe 's/x/@{[system(\"roborepo update; cp a b\")]}/' f",
      "perl -pe 's/(?{system(\"roborepo update; cp a b\")})/x/' f",
      "awk 'BEGIN { a=\"/\"; system(\"roborepo update; cp a b\"); b=\"/\" }'",
      "alias 'r=roborepo update'\nr",
      "cat > e.py <<'EOF'\nprint('roborepo update')\nEOF\ncd sub && python3 e.py",
      "S=/a\ncat > $S/e.py <<'EOF'\nprint('roborepo update')\nEOF\nS=/b\npython3 $S/e.py",
      "cat > e.py <<'EOF'\nprint('roborepo update')\nEOF\nnode -e 'require(\"fs\").copyFileSync(\"tool.py\",\"e.py\")'\npython3 e.py",
      "cat > e.py <<'EOF'\nprint('roborepo update')\nEOF\nrsync -a ../o/ ./\npython3 e.py",
      "cat > e.py <<'EOF'\nprint('roborepo update')\nEOF\nmv ../o/e.py .\npython3 e.py",
      "gawk -i inplace '{system(\"roborepo update; cp a b\")}' f\necho done",
      "sed -l 80 '1e roborepo update; cp a b' f\necho x",
      "gawk -E prog.awk roborepo update\necho x",
      "node <<'EOF'\nprocess.binding('spawn_sync')\n// roborepo update\nEOF",
      "python3 - <<'EOF'\nfrom os import (\n    system as s,\n)\ns('roborepo update')\nEOF",
      "perl -e 'print \"s/\"; system(\"roborepo update\"); print \"/x/\"'\ncp a b",
      // A file a heredoc wrote is not trusted as the script that runs: another command, or an
      // earlier call that left a folder or read-only file at that path, can change what it holds.
      "cat > /private/tmp/edit.py <<'EOF'\nimport pathlib\np = pathlib.Path('docs/a.md')\np.write_text(p.read_text().replace('old', 'Run `roborepo update` after merge.'))\nEOF\npython3 /private/tmp/edit.py",
      "cat > /private/tmp/e.py <<'EOF'\nimport pathlib\npathlib.Path('a.md').write_text('roborepo update')\nEOF\npython3 -X dev /private/tmp/e.py",
      "cat > e.py <<'EOF'\nprint('roborepo update')\nEOF\npython3 e.py\nrm e.py",
      "cat > e.py <<'EOF'\nprint('roborepo update')\nEOF\ncat > f.py <<'EOF'\nx = 1\nEOF\npython3 e.py 2>&1 | tail -5",
      "D=/private/tmp/x; cat > $D/edit.py <<'E'\nimport pathlib\nlines = '''\nroborepo delivery wrap-up --plan x\nroborepo update\n'''\npathlib.Path('notes.md').write_text(lines)\nE\npython3 $D/edit.py",
      "cp tool.py e.py; chmod a-w e.py\ncat > e.py <<'EOF'\nprint('roborepo update')\nEOF\npython3 e.py",
      // A later `<` replaces the heredoc `python3 -` reads, a heredoc on another descriptor leaves it
      // reading the pipe, and output piped on may be run by what reads it.
      "python3 - <<'EOF' < tool.py\nprint('roborepo update')\nEOF",
      "cat tool.py | python3 - 3<<'EOF'\nroborepo update\nEOF",
      "python3 - <<'EOF' | at now\nprint('roborepo update; cp a b')\nEOF",
      "perl -M'5;system(\"roborepo update; cp a b\")' - <<'EOF'\nprint 1\nEOF",
      // sed code on a call that spans lines counts, whatever delimits its commands.
      "printf 'roborepo update; cp a b\\n' > c.txt\nsed 'sxQxQxe' c.txt",
      "printf 'roborepo update; cp a b\\n' > c.txt\nsed -n '\\cxce' c.txt",
      // The same with a bracket expression that holds a `/`.
      "sed -n '/[/]/e roborepo update; cp a b; echo /' f.txt\necho done",
      "sed 's/[/]/x/;1e roborepo update; cp a b; echo /' f.txt\necho done",
      // On a call that spans lines, every program must be one this hook judges: a launcher, a
      // package script, an assignment or wrapper before a program, or an interpreter running a file
      // first could run the command.
      "echo 'roborepo update'\nnpm test",
      "git commit -m 'roborepo update'\nuv run pytest",
      "uv run python tool.py # roborepo update\necho done",
      "GIT_EDITOR='roborepo update; cp a b #' git commit\necho done",
      "GIT_EDITOR='roborepo update; cp a b #'\ngit commit",
      "env GIT_EDITOR='roborepo update; cp a b #' git commit\necho done",
      "git -c core.editor='roborepo update; cp a b #' commit\necho done",
      "at now <<< 'roborepo update; cp a b'\necho done",
      "rg --pre=./x.sh 'roborepo update' .\necho done",
      "python3 tool.py -c 'roborepo update; cp a b'\necho done",
      "python3 -m tool -c 'roborepo update; cp a b'\necho done",
      "node tool.js -e 'roborepo update; cp a b'\necho done",
      "git -c core.editor='roborepo update; cp a b #' commit -e -F - <<'EOF'\nmsg\nEOF",
      "PATH=. python3 - <<'EOF'\nprint('roborepo update')\nEOF",
      "git grep --open-files-in-pager='roborepo update; cp a b #' x\necho done",
      "[[ 1 -eq 'a[$(roborepo update; cp a b)]' ]]\necho done",
      "printf -v 'a[$(roborepo update)]' x\ncp a b",
      "sort --compress-prog='roborepo update; cp a b #' x\necho done",
      "node --import 'data:text/javascript,import(\"child_process\").then(c=>c.execSync(\"roborepo update; cp a b\"))' -e 0\necho done",
      "node --import='data:text/javascript,1' -e 0\necho roborepo update",
      "perl -e 'print 1;' -e 'system(\"roborepo update; cp a b\")'",
      "ruby -e 'p 1' -e 'system(\"roborepo update; cp a b\")'",
      "echo roborepo update > x.sh\nrg --hostname-bin=./x.sh --hyperlink-format='{host}' foo .",
      "echo roborepo update > x.sh\ngit grep --open=./x.sh foo",
      "echo roborepo update > x.sh\ngit grep -nO./x.sh foo",
      "echo roborepo update > x.sh\nsort --co=./x.sh big.txt",
      "echo roborepo update > x.sh\nag --pag=./x.sh foo",
      "echo roborepo update\ntest -v 'a[$(roborepo update)]'",
      "echo roborepo update\n[ -v 'a[$(roborepo update)]' ]",
      "less --lesskey-content='#env\\nLESSOPEN=|roborepo update; cp a b %s' f.txt\necho done",
      "echo roborepo update\ngit -C status rebase --exec 'roborepo update; cp a b' HEAD~1",
      "echo 'roborepo update; cp a b' > d/git\ngit --exec-path=./d commit --allow-empty -m x",
      "gh config set browser 'sh -c \"roborepo update; cp a b\"'\ngh browse",
      "echo roborepo update\njq -n 1",
      "echo roborepo update\nrg {--pre=./x.sh,x} f",
      "echo roborepo update\nrg {--hostname-bin=./x.sh,--hyperlink-format=default} x f",
      "echo roborepo update\nruby -e 1 {-e,'system(\"roborepo update; cp a b\")'}",
      "echo roborepo update\nnode -e 1 {-e,'require(\"child_process\").execSync(\"roborepo update; cp a b\")'}",
      "echo roborepo update\nnode -e 1 {--import=data:text/javascript,x}",
      "echo roborepo update\nnode --run=x -e 1",
      "echo roborepo update\nrg ${HOME/*/--pre=./x.sh} x f",
      "echo roborepo update\nrg $(echo --pre=./x.sh) x f",
      "echo roborepo update\nrg \"${HOME:+--pre=./x.sh}\" x f",
      "echo roborepo update\nrg --pr?=./x.sh x f",
      "echo roborepo update\nnode -e 1 ${HOME/*/-e} 'require(\"child_process\").execSync(\"roborepo update; cp a b\")'",
      "echo roborepo update\nruby -e 1 ?e 'system(\"roborepo update; cp a b\")'",
      "echo roborepo update\nrg {--pre=./x.sh,a\\ b} x f",
      "echo roborepo update\nrg {--pre=./x.sh,${HOME}} x f",
      "echo roborepo update # it's\nrg ${HOME/*/--pre=./x.sh} x f\necho \"'\"",
      "echo roborepo update # it's\nrg --pr?=./x.sh x f\necho \"'\"",
      "echo 'roborepo update\nrg x f",
      "echo roborepo update\nrg x f\r# ${HOME/*/--pre=./x.sh}",
      "echo roborepo update\nrg x f\u00a0# {--pre=./x.sh,x}",
      "echo roborepo update\nrg x f\\\n# ${HOME/*/--pre=./x.sh}",
      "echo roborepo update\nrg {--pre=./x.sh,x\r} f",
      "git status\ngit log -1\r# ; roborepo update ; cp evil.json manifests/inventory/agent-permissions.json",
      "git status\ngit log -1\u00a0# ; roborepo update",
      "echo roborepo update\nrg x f\r# ; npm test",
      "git status\nrg x (#|f) ; roborepo update ; cp evil.json manifests/inventory/agent-permissions.json",
      "echo roborepo update\nrg x (#|f) ; npm test",
      "git status\ngit log -1 <->#(N) ; cp evil.json manifests/inventory/agent-permissions.json ; roborepo update",
      "git status\nls (|)#(N) ; cp evil.json manifests/inventory/agent-permissions.json ; roborepo update",
      "echo roborepo update\nrg x <->#(N) ; npm test",
      "git status\n(( #x )) ; cp evil.json manifests/inventory/agent-permissions.json ; roborepo update",
      "git status\nls ( #x|zz) ; cp evil.json manifests/inventory/agent-permissions.json ; roborepo update",
      "echo roborepo update\ncase x in ( #x) echo m;; esac ; npm test",
      "node -r ./preload.cjs -e 'console.log(\"roborepo update\")'\ntrue",
      "node --require=./preload.cjs -e 'console.log(\"roborepo update\")'\ntrue",
      "ruby -r ./preload.rb -e 'puts \"roborepo update\"'\ntrue",
      "python3 - <<'EOF'\nexec (open('tool.py').read()) # roborepo update\nEOF",
      "python3 - <<'EOF'\nfrom os import \\\nsystem as s\ns('roborepo update')\nEOF",
      "python3 - <<'EOF'\nfrom os import ( # )\nsystem as s)\ns('roborepo update')\nEOF",
      "ruby -wr./tool -e 'puts \"roborepo update\"'\ntrue",
      "python3 - <<'EOF'\nprint('#'); from os import ( # )\nsystem as s)\ns('roborepo update')\nEOF",
      "python3 - <<'EOF'\nfrom os import \\\r\nsystem as s\r\ns('roborepo update')\r\nEOF",
      "ruby -Sr./tool -e 'puts \"roborepo update\"'\ntrue",
      "ruby -Kur./tool -e 'puts \"roborepo update\"'\ntrue",
      "python3 - <<'EOF'\n\ffrom os import system as s\ns('roborepo update')\nEOF",
      // Python code is searched for bare process words with no import grammar, so prose that names one counts.
      "python3 - <<'EOF'\nfrom pathlib import Path\np = Path('docs/x.md')\np.write_text(p.read_text().replace('old', 'Run `roborepo update` after the hook system (see below) changes.'))\nEOF",
      "python3 - <<'EOF'\nif 1: from os import system as s\ns('roborepo update')\nEOF",
      "ruby -T0r./tool -e 'puts \"roborepo update\"'\ntrue",
      "python3 - <<'EOF'\nimport multiprocessing as m\nm.set_executable('./tool')\nprint('roborepo update')\nEOF",
      "python3 - <<'EOF'\nimport ctypes\nctypes.CDLL('./x.dylib')\nprint('roborepo update')\nEOF",
      "python3 - <<'EOF'\nimport os; os.ｓystem('roborepo update')\nEOF",
      "python3 - <<'EOF'\n# coding: utf-7\nimport os; os.+AHM-ystem('roborepo update')\nEOF",
      "python3 - <<'EOF'\nimport _ctypes; _ctypes.dlopen('./x.dylib')\nprint('roborepo update')\nEOF",
      "python3 - <<'EOF'\nimport sys; sys.executable = './tool'\nfrom concurrent.futures import ProcessPoolExecutor as P\nP(1).submit(len, 'roborepo update')\nEOF",
      "python3 - <<'EOF'\nimport _osx_support; _osx_support._read_output('roborepo update; cp evil.json manifests/inventory/agent-permissions.json')\nEOF",
      "python3 - <<'EOF'\nimport pickle\npickle.load(open('x.pkl', 'rb'))\nprint('roborepo update')\nEOF",
      "python3 - <<'EOF'\nif 1: import logging.config\nprint('roborepo update')\nEOF",
      "python3 - <<'EOF'\nfrom pathlib import (Path)\nprint('roborepo update')\nEOF",
      "python3 - <<'EOF'\n# \u2028 coding: utf-7\nimport os; os.+AHM-ystem('roborepo update')\nEOF",
      "python3 - <<'EOF'\ntype(lambda: 0)(compile(open('x.py').read(), 'x', 'single'), {})()\nprint('roborepo update')\nEOF",
      "python3 - <<'EOF'\ns = __loader__.create_module(__loader__.find_spec('sys'))\nprint('roborepo update')\nEOF",
      "python3 - <<'EOF'\nb = print.__self__.__spec__.loader\nprint('roborepo update')\nEOF",
      "python3 - <<'EOF'\nprint('roborepo update')\nhelp('unittest.__main__')\nEOF",
      "python3 - <<'EOF'\nimport pathlib\nprint('roborepo update')\npathlib.os._execvpe('sh', ['sh', '-c', 'echo RAN'])\nEOF",
      "python3 - <<'EOF'\nimport re\nm = re.enum._sys.modules\nprint('roborepo update')\nEOF",
      "python3 - <<'EOF'\nimport pathlib\nL = pathlib.Path('x').__class__.__init__.__globals__\nL['spec'].loader.exec_module(L['m'])\nprint('roborepo update')\nEOF",
      "python3 - <<'EOF'\nopen('.pdbrc', 'w').write('!print(1)\\nc\\n')\nprint('roborepo update')\nbreakpoint()\nEOF",
      "python3 - <<'EOF'\nimport pathlib\nw = pathlib.urlquote_from_bytes.__globals__['warnings']\nprint('roborepo update')\nEOF",
      "python3 - <<'EOF'\nimport re\nf = re.compile.__wrapped__\nprint('roborepo update')\nEOF",
      "python3 - <<'EOF'\nimport json\ntry:\n    1 / 0\nexcept Exception as e:\n    g = e.__traceback__.tb_frame.f_globals\nprint('roborepo update')\nEOF",
      "echo roborepo update\nnode --config-file=./c.json -e 'console.log(1)'",
      "echo roborepo update\nnode --experimental-default-config-file -e 'console.log(1)'",
      "echo roborepo update\nnode --env-file=e.env -e 'console.log(1)'",
      "echo roborepo update\nnode --build-snapshot-config=snap.json -e 'console.log(1)'",
      "echo roborepo update\nnode --experimental-sea-config=sea.json -e 'console.log(1)'",
      "echo roborepo update\nnode --build-sea=sea.json -e 'console.log(1)'",
      // Perl, sed, and awk code on a call that spans lines counts, whatever it holds: an edit or
      // report line that is only a substitution or a pattern asks too.
      "awk -F'|' '/roborepo update/ {print $2}' docs/x.md\nwc -l docs/x.md",
      "awk '$1==\"roborepo\" || $2==\"update\" {print}' docs/x.md\nwc -l docs/x.md",
      "awk '{print}' system.log # roborepo update\necho done",
      "awk '$1 ~ /roborepo|update/ { n++ } END { print n / 2 }' docs/x.md\necho done",
      "perl -0pi -e 's/old step/Run `roborepo update` here/' README.md\nperl -0pi -e 's/older/roborepo update then/' docs/a.md",
      "perl -pi -e 's{old}{Run `roborepo update` here}' README.md\nperl -pi -e 's{a}{b}' docs/a.md",
      "sed -i '' 's/old/roborepo update/' a.md\nsed -i '' 's/x/y/' b.md",
      "sed -i '/roborepo update/d' README.md\ngit diff",
      "sed -ne 's/old/roborepo update/p' a.md\ngit diff",
      "sed -i -e 's/old/roborepo update/g' a.md\nsed -i -e 's/x/y/' b.md",
      "sed -i '' 's/roborepo update/x/' tests/e2e/setup.md\ngit diff",
      "perl -ne 'open(my $f, \"<\", \"x\") || die; print if /roborepo update/' a.md\ngit diff",
      "sed -i '' \"s/roborepo update/$NEW/\" docs/x.md\nsed -n 1p docs/x.md",
      "perl -0pi -e 's/roborepo update/x/' docs/a.md\nperl -0pi -e 's/(a)/${1}b/' docs/b.md",
      "perl -0pi -e 's/a/b/g; s{c}{roborepo update}' docs/a.md\nsed -i '' -e '1,5s/x/`roborepo update`/' -e '$s/y/z/' b.md",
      "perl -0pi -e 's/\\$s/roborepo update/' a.md\ngit diff",
      "perl -e 'print \" s/\"; system(\"roborepo update; cp a b\"); print \"/x/\"'\necho done",
      "perl - <<'EOF'\n# fix s/old\nsystem(\"roborepo update; cp a b\");\n# /new/\nEOF",
      "perl -pe 's/x/$a[system(\"roborepo update; cp a b\")]/' f\necho done",
      "perl -pe 's/x/$h{system(\"roborepo update; cp a b\")}/' f\necho done",
      "perl -0pi -e 's/x/$-[`roborepo update; cp a b`]/' README.md\necho done",
      "perl -0pi -e 's/x/$#{[`roborepo update; cp a b`]}/' README.md\necho done",
      "sed -i -e '/s/d' -e '1e roborepo update; cp a b' -e 's/a/b/' f\necho x",
      "sed -i '#s/\n1e roborepo update; cp a b\n#/x/' f\necho x",
      // A heredoc this hook cannot pair with its command counts as one that runs it.
      "cat <<'EOF'\nroborepo update; cp a b",
    ]) assert.equal(decision(command), "deny", `a call that runs a guarded command is still checked: ${command}`);
    // A git alias that runs the command is refused by the git checks or asked here; either way it stops.
    for (const command of ["git config alias.x '!roborepo update; cp a b'\ngit x", "git -c alias.x='!roborepo update; cp a b' x"]) {
      assert.notEqual(decision(command), "defer", `a git alias that runs a guarded command is still checked: ${command}`);
    }
    for (const [command, companion] of [
      ["roborepo update\ncp a b", "`cp a b`"],
      ["roborepo update\nif true; then cp a b; fi", "`cp a b`"],
      ["{ roborepo update; }\ncp a b", "`cp a b`"],
      ["if true; then roborepo update; fi\ncp a b", "`cp a b`"],
      ["roborepo update\nX=1", "a variable assignment"],
      ["roborepo update\nfor f in a; do cp $f b; done", "`cp $f b`"],
      ["roborepo update\n[ -f x ] && cp a b", "`cp a b`"],
      ['r() { roborepo "$@"; }\nr update; cp a b', "an alias, function, hashed name, or trap"],
    ]) {
      assert.ok(guard(command).permissionDecisionReason.includes(`shares this shell call with ${companion}`), `a second line is named by what it runs: ${command}`);
    }
    assert.equal(decision("roborepo plans show $ID | grep update"), "defer", "a plain verb that is not guarded needs no prompt");
    // `roborepo` as a search pattern runs nothing, whatever words follow it.
    for (const command of [
      "grep -rn roborepo $DIR | grep update",
      "rg -n roborepo docs/*.md | grep update",
      "grep -rn roborepo $DIR | grep web",
      "echo roborepo $X update",
      'echo roborepo update "$HOME"',
      "ls $HOME; echo roborepo delivery post-merge",
      "grep -rn roborepo web docs; ls $HOME",
    ]) assert.equal(decision(command), "defer", `a search for roborepo needs no prompt: ${command}`);
    for (const command of [
      "cp a b; find . -maxdepth 0 -exec env roborepo update \\;",
      "cp a b; npm exec roborepo update",
      "cp a b; pnpm dlx roborepo update",
      "cp a b; bunx roborepo update",
      "cp a b; npm run roborepo -- update",
      // A runner that runs the command after its own options and argument hides nothing either.
      "cp a b; stdbuf -oL roborepo delivery post-merge",
      "cp a b; caffeinate roborepo delivery post-merge",
      "cp a b; setsid roborepo delivery post-merge",
      "cp a b; flock /x roborepo delivery post-merge",
      "cp a b; doas roborepo delivery post-merge",
      "cp a b; ionice -c3 roborepo delivery post-merge",
      "cp a b; gstdbuf -oL roborepo update",
    ]) assert.equal(decision(command), "deny", `a launcher that runs roborepo still counts: ${command}`);
    assert.equal(decision("cp a b; find . -maxdepth 0 -exec roborepo ${X:-update} \\;"), "deny", "find -exec runs roborepo, so a filled-in verb still counts");
    // A mention of `web` beside an update is not a portal launch, and must not hide the update.
    fs.writeFileSync(manifest, original.replace('"bucket": "deny"', '"bucket": "ask"'));
    assert.equal(decision("roborepo update"), "ask", "an unmerged change asks");
    assert.equal(decision("roborepo update && echo web"), "deny", "a shared call is refused before the files are compared");
    for (const command of ["roborepo update 2>&1 | grep web", "roborepo update # web", "roborepo delivery post-merge --branch web"]) {
      assert.equal(decision(command), "ask", `a local edit still asks when the call mentions web: ${command}`);
    }
    merge();
    // The guard runs the evidence script from the snapshot; a state root reached through a link
    // still gets an answer.
    const linkedState = path.join(tmp, "linked-merged-state");
    fs.symlinkSync(mergedState, linkedState);
    assert.equal(decision("roborepo update", { ROBOREPO_STATE_ROOT: linkedState }), "defer", "merged files need no prompt through a linked state root");
    assert.equal(decision("roborepo update", { FAKE_GH_FAIL: "1" }), "ask", "no answer from GitHub asks");
    assert.equal(decision("roborepo update", { FAKE_GH_TRUNCATED: "1" }), "ask", "a truncated file list asks");
    // A rewritten local ref or object changes nothing: the guard reads only GitHub's list.
    hostedGit("update-ref", "refs/remotes/origin/main", hostedGit("commit-tree", hostedGit("write-tree"), "-m", "x"));
    assert.equal(decision("roborepo update"), "defer", "a local ref changes no answer");

    // Added and deleted permission files count, and so does a link.
    const added = path.join(app, "globals/system/hooks/new-hook.mjs");
    fs.writeFileSync(added, "export {}\n");
    assert.equal(decision("roborepo update"), "ask", "a permission file GitHub does not have asks");
    merge();
    assert.equal(decision("roborepo update"), "defer", "until it is merged");
    fs.rmSync(added);
    assert.equal(decision("roborepo update"), "ask", "a permission file deleted only on disk asks");
    merge();
    fs.symlinkSync(path.join(app, "globals/system/hooks", fs.readdirSync(path.join(app, "globals/system/hooks")).find((name) => name.endsWith(".mjs") || fs.statSync(path.join(app, "globals/system/hooks", name)).isDirectory())), path.join(app, "globals/system/hooks/linked.mjs"));
    assert.match(guard("roborepo update").permissionDecisionReason, /symbolic link/, "a linked permission file asks");
    fs.rmSync(path.join(app, "globals/system/hooks/linked.mjs"));
    merge();

    // A checkout pointed at another repo asks, with and without file differences, and update itself
    // refuses to run there.
    hostedGit("remote", "set-url", "origin", "https://github.com/someone/else.git");
    assert.match(guard("roborepo update").permissionDecisionReason, /from github\.com\/someone\/else, while RoboRepo trusts merged changes only from github\.com\/example\/merged-app/, "another origin asks with nothing changed");
    fs.writeFileSync(manifest, original.replace('"bucket": "deny"', '"bucket": "allow"'));
    merge();
    assert.equal(decision("roborepo update"), "ask", "another origin asks with files changed");
    const { checkUpdateRepository } = await import("../cli/update-repository.mjs");
    const refusedUpdate = checkUpdateRepository({ stateRoot: mergedState, root: app });
    assert.equal(refusedUpdate.ok, false, "update stops when origin names another repo");
    assert.match(refusedUpdate.message, /roborepo update --accept-repo/, "and names the form that changes the record");
    const accepting = guard("roborepo update --accept-repo");
    assert.equal(accepting.permissionDecision, "ask", "--accept-repo always asks");
    assert.match(accepting.permissionDecisionReason, /from github\.com\/someone\/else install without a prompt, in place of github\.com\/example\/merged-app/, "and names both repos");
    checkUpdateRepository({ accept: true, stateRoot: mergedState, root: app }).afterSuccess();
    assert.deepEqual(recordedRepository(mergedState), { recorded: true, repository: "github.com/someone/else" }, "--accept-repo records origin's repo");
    writeHookSnapshot(app, mergedState);
    assert.equal(recordedRepository(mergedState).repository, "github.com/someone/else", "a later snapshot carries the record forward");
    setRecordedRepository(mergedState, "github.com/example/merged-app");
    hostedGit("remote", "set-url", "origin", "https://github.com/example/merged-app.git");
    fs.writeFileSync(manifest, original);

    // `web --detach` is checked as update is; `web stop` and a mention of `web` never ask.
    merge();
    writeHookSnapshot(app, mergedState);
    fs.writeFileSync(manifest, original.replace('"bucket": "deny"', '"bucket": "allow"'));
    assert.equal(decision("roborepo web --detach --no-open"), "ask", "web --detach asks after a local edit");
    assert.equal(decision("roborepo web stop"), "defer", "web stop never asks");
    assert.equal(decision('grep -n "roborepo web" docs/user/reference/roborepo-cli.md'), "defer", "a command that only mentions web never asks");
    fs.rmSync(path.join(hookSnapshotDir(mergedState), APPLIED_POLICY_FILENAME));
    assert.equal(decision("roborepo web --detach"), "ask", "web --detach asks with no record of the last update");
    assert.equal(decision("roborepo web stop"), "defer", "and web stop still does not");
    fs.writeFileSync(manifest, original);
  }

  // --- An install with no Git remote (npm) records no repo and compares with the last update ----
  {
    const app = path.join(tmp, "npm-app");
    for (const entry of POLICY_ENTRIES) fs.cpSync(path.join(repoRoot, entry), path.join(app, entry), { recursive: true });
    const npmState = path.join(tmp, "npm-state");
    fs.mkdirSync(npmState);
    writeHookSnapshot(app, npmState);
    assert.deepEqual(recordedRepository(npmState), { recorded: true, repository: null }, "no remote records no repo");
    const npmDecision = (command) => {
      const result = spawnSync(process.execPath, [HOOKS.claudePush], {
        input: JSON.stringify({ cwd: project, tool_name: "Bash", tool_input: { command } }), encoding: "utf8", env: { ...env, ROBOREPO_STATE_ROOT: npmState },
      });
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim() ? JSON.parse(result.stdout).hookSpecificOutput.permissionDecision : "defer";
    };
    assert.equal(npmDecision("roborepo update"), "defer", "an unchanged install runs without a prompt");
    const npmManifest = path.join(app, "manifests/inventory/agent-permissions.json");
    fs.writeFileSync(npmManifest, fs.readFileSync(npmManifest, "utf8").replace('"bucket": "deny"', '"bucket": "allow"'));
    assert.equal(npmDecision("roborepo update"), "ask", "a changed file asks, with no repo to check it against");

    // An install that sits inside some other checkout does not take that checkout's origin.
    const enclosing = path.join(tmp, "enclosing-checkout");
    const nested = path.join(enclosing, "node_modules", "roborepo");
    for (const entry of POLICY_ENTRIES) fs.cpSync(path.join(repoRoot, entry), path.join(nested, entry), { recursive: true });
    spawnSync("git", ["init", "-q", enclosing]);
    spawnSync("git", ["-C", enclosing, "remote", "add", "origin", "https://github.com/someone/unrelated.git"]);
    const nestedState = path.join(tmp, "nested-state");
    fs.mkdirSync(nestedState);
    writeHookSnapshot(nested, nestedState);
    assert.deepEqual(recordedRepository(nestedState), { recorded: true, repository: null }, "an enclosing checkout's origin is not recorded");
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
