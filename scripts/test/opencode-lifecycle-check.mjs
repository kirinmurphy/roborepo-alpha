#!/usr/bin/env node
// OpenCode through RoboRepo's real install commands, in a throwaway home with a stub `opencode`:
// apply, change settings and packages, apply again, repair check, session titles, and uninstall. The
// home has only OpenCode, so it also shows that no other harness's home is created.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { withIsolatedUninstallSweep } from "./lib/uninstall-process-sweep.mjs";
import { hostHarnessIsolationEnv } from "./portal-ui/host-harness-isolation.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const cli = path.join(repoRoot, "scripts/cli/main.mjs");
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-opencode-lifecycle-")));
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));

function makeHome(name, config) {
  const home = path.join(tmp, name);
  const opencodeHome = path.join(home, ".config", "opencode");
  const bin = path.join(home, "bin");
  fs.mkdirSync(opencodeHome, { recursive: true });
  fs.mkdirSync(bin);
  if (config) fs.writeFileSync(path.join(opencodeHome, "opencode.json"), `${JSON.stringify(config, null, 2)}\n`);
  fs.writeFileSync(path.join(bin, "opencode"), "#!/bin/sh\n[ \"$1\" = --version ] && echo 'opencode v2.4.6'\nexit 0\n", { mode: 0o755 });
  // Codex creates its home when asked for its version, so a host Codex must not be reachable.
  const isolation = hostHarnessIsolationEnv(home);
  const env = withIsolatedUninstallSweep({
    ...process.env, ...isolation, HOME: home, PATH: `${bin}${path.delimiter}${isolation.PATH}`,
    ROBOREPO_STATE_ROOT: path.join(home, ".roborepo"), ROBOREPO_ON_CONFLICT: "keep",
  });
  const run = (command, args) => {
    const result = spawnSync(command, args, { cwd: home, env, encoding: "utf8", input: "" });
    assert.equal(result.status, 0, `${args.join(" ")} failed:\n${result.stdout}\n${result.stderr}`);
    return result.stdout;
  };
  return {
    home, opencodeHome,
    configFile: path.join(opencodeHome, "opencode.json"),
    readConfig: () => JSON.parse(fs.readFileSync(path.join(opencodeHome, "opencode.json"), "utf8")),
    roborepo: (...args) => run(process.execPath, [cli, ...args]),
    module: (code) => run(process.execPath, ["--input-type=module", "-e", code]),
    uninstall: () => run("bash", [path.join(repoRoot, "scripts/install/uninstall.sh")]),
  };
}
const moduleUrl = (relative) => JSON.stringify(new URL(`../../${relative}`, import.meta.url).href);
const renderPermissions = `const { renderPermissionsToHome, readPermissionOverrides } = await import(${moduleUrl("scripts/cli/permissions-render.mjs")}); renderPermissionsToHome({ overrides: readPermissionOverrides() });`;

// A home whose opencode.json RoboRepo created: uninstall removes it, whatever was enabled since.
{
  const h = makeHome("created");
  const ownSkill = path.join(h.home, ".roborepo", "workspace", "skills", "mine");
  fs.mkdirSync(ownSkill, { recursive: true });
  fs.writeFileSync(path.join(ownSkill, "SKILL.md"), "---\nname: mine\ndescription: mine\n---\n");
  h.roborepo("bundle", "apply", "base");
  h.module(`const { applyWorkspaceAssets } = await import(${moduleUrl("scripts/cli/workspace-resources.mjs")}); applyWorkspaceAssets();`);
  assert.ok(fs.existsSync(path.join(h.opencodeHome, "skills", "mine", "SKILL.md")), "a skill from the person's workspace reaches OpenCode");
  h.roborepo("package", "enable", "plan-suite");
  h.roborepo("package", "enable", "github-agent-identity");
  // A person's setting, and the render an update ends with.
  fs.writeFileSync(path.join(h.home, ".roborepo", "command-overrides.json"), JSON.stringify({ behaviors: { "pull-code": "deny" } }));
  h.module(renderPermissions);
  const denied = () => h.readConfig().policies.some((policy) => policy.resource === "shell:git pull *");
  assert.ok(denied(), "the person's deny is a policy");
  h.roborepo("bundle", "apply", "base");
  assert.ok(denied(), "applying the baseline again keeps it");
  assert.equal(h.readConfig().plugins[0].options.env.GH_TOKEN, "", "and the identity package's shell variables");

  const status = () => h.roborepo("package", "status", "plan-suite");
  assert.match(status(), /enabled/);
  fs.rmSync(path.join(h.opencodeHome, "commands", "plan-write.md"));
  assert.doesNotMatch(status().split("\n")[0], /\benabled\b/, "a missing OpenCode command wrapper shows in package status");
  const rules = JSON.parse(h.module(`const { readLiveRulesFile } = await import(${moduleUrl("scripts/cli/config-live-rules.mjs")}); const { installed, path } = readLiveRulesFile("opencode"); console.log(JSON.stringify({ installed, path }));`));
  assert.deepEqual(rules, { installed: true, path: path.join(h.opencodeHome, "AGENTS.md") }, "the portal finds OpenCode's rules");

  h.uninstall();
  assert.ok(!fs.existsSync(h.configFile), "uninstall removes the config RoboRepo created");
  assert.ok(!fs.existsSync(path.join(h.opencodeHome, "roborepo")), "and its folder");
  for (const other of [".claude", ".codex"]) assert.ok(!fs.existsSync(path.join(h.home, other)), `${other} was never created`);
}

// A home with the person's own config: their edits survive updates, and uninstall gives it back.
{
  const original = { model: "openai/gpt", theme: "mine" };
  const h = makeHome("existing", original);
  h.roborepo("bundle", "apply", "base");
  assert.equal(h.readConfig().model, original.model, "the person's settings stay");
  const { theme: _theme, ...edited } = h.readConfig();
  fs.writeFileSync(h.configFile, `${JSON.stringify(edited, null, 2)}\n`);
  h.roborepo("bundle", "apply", "base");
  // Compares the active file with its backup, which every update and doctor run does.
  const repair = spawnSync(process.execPath, [path.join(repoRoot, "scripts/cli/local-config-repair.mjs"), "--check"], {
    cwd: h.home, encoding: "utf8", env: { ...process.env, HOME: h.home, ROBOREPO_STATE_ROOT: path.join(h.home, ".roborepo") },
  });
  assert.doesNotMatch(repair.stderr, /Error|at file:/, `the repair check reads an OpenCode config: ${repair.stderr}`);
  h.uninstall();
  assert.deepEqual(h.readConfig(), { model: original.model }, "uninstall gives the person's own config back, without the setting they deleted since");
}

// Every OpenCode session shares one database, so a title lookup has to say which session it wants.
{
  let sqlite = null;
  try { sqlite = await import("node:sqlite"); } catch { console.log("skip: node:sqlite is unavailable in this Node"); }
  if (sqlite) {
    const h = makeHome("titles");
    const data = path.join(h.home, ".local", "share", "opencode");
    fs.mkdirSync(data, { recursive: true });
    const db = new sqlite.DatabaseSync(path.join(data, "opencode.db"));
    db.exec(`CREATE TABLE session_v2 (id text, title text, model text, cost real, tokens_input integer, tokens_output integer, tokens_reasoning integer, tokens_cache_read integer, tokens_cache_write integer);
      CREATE TABLE session_message (session_id text, type text, data text);
      INSERT INTO session_v2 VALUES ('ses_a', 'First', null, 0, 1, 1, 0, 0, 0), ('ses_b', 'Second', null, 0, 1, 1, 0, 0, 0);`);
    db.close();
    const detail = h.module(`const { loadSessionDetail } = await import(${moduleUrl("scripts/cli/telemetry.mjs")}); console.log(JSON.stringify(loadSessionDetail({ id: "ses_b", harness: "opencode" })));`);
    assert.equal(JSON.parse(detail.trim().split("\n").at(-1)).title, "Second", "the Tokens page's session detail titles the session it was asked for");
  }
}

console.log("opencode lifecycle: apply, reapply, repair check, package status, titles, and uninstall hold in an OpenCode-only home");
