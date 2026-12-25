#!/usr/bin/env node
// A complete uninstall leaves nothing of RoboRepo's, on every registered harness, and keeps what the
// person made. Two throwaway homes with stub harness programs go through install, packages, update, and
// uninstall, and are compared with how they started: one empty, one with the person's own config,
// rules, skills, hooks, shell profile, and workspace, some of it changed after the install.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { withIsolatedUninstallSweep } from "./lib/uninstall-process-sweep.mjs";
import { DELIVERY_RECORD_FOLDERS } from "../harnesses/delivery-records.mjs";
import { listHarnessProviders } from "../harnesses/registry.mjs";
import { withdrawJsonConfig } from "../harnesses/config-withdraw.mjs";
import { withdrawCodexConfig } from "../cli/root-config-merge.mjs";
import { registerLocalRoot, registerLocalRootPath, updateRegistry, upsertRepository } from "../../modules/repositories/registry.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-uninstall-nothing-")));
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));
const STUB_VERSIONS = { claude: "2.1.330 (Claude Code)", codex: "codex-cli 0.174.0", opencode: "opencode v2.4.6" };
const json = (value) => `${JSON.stringify(value)}\n`;

function makeHome(name, files = {}, versions = STUB_VERSIONS) {
  const home = path.join(tmp, name);
  const bin = path.join(tmp, `${name}-bin`);
  const write = (file, text, mode) => {
    const target = path.join(home, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text, { mode });
  };
  fs.mkdirSync(bin);
  for (const { manifest } of listHarnessProviders()) {
    const version = versions[manifest.id];
    assert.ok(version, `this check needs a stub version for ${manifest.id}`);
    fs.writeFileSync(path.join(bin, manifest.commandName), `#!/bin/sh\n[ "$1" = --version ] && echo "${version}"\nexit 0\n`, { mode: 0o755 });
    fs.mkdirSync(manifest.paths.home.path.replace("~", home), { recursive: true });
  }
  for (const [file, text] of Object.entries(files)) write(file, text);
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(GIT_|GH_|GITHUB_TOKEN|XDG_|ROBOREPO_)/.test(key)));
  const env = withIsolatedUninstallSweep({
    ...inherited, HOME: home, SHELL: "/bin/zsh", NODE_ENV: "test", ROBOREPO_TEST_DESKTOP_ROOTS: "{}",
    PATH: [bin, path.dirname(process.execPath), "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(path.delimiter),
    GIT_CONFIG_GLOBAL: path.join(tmp, "gitconfig"), GIT_CONFIG_NOSYSTEM: "1", TMPDIR: path.join(tmp, `${name}-tmp`),
  });
  fs.mkdirSync(env.TMPDIR);
  fs.writeFileSync(env.GIT_CONFIG_GLOBAL, "");
  const run = (command, ...args) => {
    const result = spawnSync(command, args, { cwd: home, env, encoding: "utf8", input: "" });
    assert.equal(result.status, 0, `${args.join(" ")} failed:\n${result.stdout}\n${result.stderr}`);
    return result.stdout;
  };
  return {
    home, write, run,
    read: (file) => fs.readFileSync(path.join(home, file), "utf8"),
    roborepo: (...args) => run(process.execPath, path.join(repoRoot, "scripts/cli/main.mjs"), ...args),
    script: (file, ...args) => run("bash", path.join(repoRoot, file), ...args),
  };
}

// Every path under the home: a file by its content, a link by its target, a folder by its name.
function contents(home) {
  return Object.fromEntries(fs.readdirSync(home, { recursive: true, withFileTypes: true }).map((entry) => {
    const file = path.join(entry.parentPath, entry.name);
    const held = entry.isSymbolicLink() ? `-> ${fs.readlinkSync(file)}` : entry.isDirectory() ? "folder" : fs.readFileSync(file, "utf8");
    return [path.relative(home, file), held];
  }));
}

function installEverything(h) {
  h.script("scripts/install/main.sh", "--no-presets-onboard", "--on-conflict", "keep");
  // Before any update: a sandboxed shell may write inside these folders but cannot create their parent.
  assert.ok(h.read(".claude/settings.json").includes(DELIVERY_RECORD_FOLDERS[0]), "the first install grants the record folders");
  for (const folder of ["~/.roborepo/scratch", ...DELIVERY_RECORD_FOLDERS]) {
    assert.ok(fs.existsSync(folder.replace("~", h.home)), `the first install creates ${folder}`);
  }
  for (const id of ["plan-suite", "telemetry", "github-agent-identity"]) h.roborepo("package", "enable", id);
  h.roborepo("update");
}

// --- an empty home is exactly as it was ------------------------------------------------------------
{
  const h = makeHome("empty");
  const before = contents(h.home);
  installEverything(h);
  assert.ok(Object.keys(contents(h.home)).length > 100, "the install put files there to remove");
  const preview = contents(h.home);
  h.script("scripts/install/uninstall.sh", "--dry-run");
  assert.deepEqual(contents(h.home), preview, "a dry run changes nothing");
  h.script("scripts/install/uninstall.sh");
  assert.deepEqual(contents(h.home), before, "uninstall leaves the home as it found it");
}

// --- what the person made stays, also when they made it after the install -------------------------------
{
  const own = {
    ".zshrc": '# mine\n\nexport PATH="${HOME}/.local/bin:${PATH}"\nalias ll="ls -l"\n',
    ".bashrc": "# mine too\n",
    ".claude/settings.json": json({ model: "opus", env: { OLD_TOKEN: "x", KEPT: "1" }, permissions: { allow: ["Bash(make *)", "Bash(git add:*)"] }, hooks: { Stop: [{ hooks: [{ type: "command", command: "say done" }] }] } }),
    ".claude/CLAUDE.md": "# mine\n", ".claude/skills/mine/SKILL.md": "mine\n", ".claude/commands/mine.md": "mine\n", ".claude/notes_original_draft.md": "mine\n",
    ".codex/config.toml": '# my model\nmodel = "gpt-6"\napproval_policy = "never"\n\n[mcp_servers.mine]\ncommand = "x"\n\n[mcp_servers.old]\ncommand = "y"\n',
    ".codex/AGENTS.md": "# mine\n", ".codex/hooks.json": json({ hooks: { Stop: [{ hooks: [{ type: "command", command: "say done" }] }] } }),
    ".config/opencode/opencode.json": json({ model: "openai/gpt", username: "old", permissions: [{ action: "shell", resource: "make *", effect: "deny" }, { action: "shell", resource: "old *", effect: "allow" }] }),
    ".config/opencode/AGENTS.md": "# mine\n", ".config/opencode/commands/mine.md": "mine\n",
  };
  const h = makeHome("own", own);
  const before = contents(h.home);
  installEverything(h);

  // Edits after the install, by the person or by the harness itself.
  const edit = (file, change) => { const value = JSON.parse(h.read(file)); change(value); h.write(file, `${JSON.stringify(value, null, 2)}\n`); };
  edit(".claude/settings.json", (c) => { c.theme = "dark"; c.permissions.allow.push("Bash(later *)"); delete c.env.OLD_TOKEN; });
  h.write(".codex/config.toml", `${h.read(".codex/config.toml").replace(/\[mcp_servers\.old\]\ncommand = "y"\n/, "")}\n[projects."/x"]\ntrust_level = "trusted"\n`);
  edit(".config/opencode/opencode.json", (c) => {
    c.theme = "dark";
    delete c.username;
    // A broad rule put before the person's older deny, which must go on winning; a later rule; and the
    // person's own copy of one RoboRepo also writes.
    c.permissions = c.permissions.filter((rule) => rule.resource !== "old *");
    c.permissions.splice(c.permissions.findIndex((rule) => rule.resource === "make *"), 0, { action: "shell", resource: "*", effect: "allow" });
    c.permissions.push({ action: "shell", resource: "later *", effect: "ask" }, { action: "shell", resource: "git push *", effect: "ask" });
  });
  h.write(".roborepo/workspace/packages/mine/notes.md", "mine\n");
  h.write(".roborepo/scratch/topic/x.txt", "temporary\n");
  h.write(".roborepo/delivery/ci/record.json", "{}\n");

  // A repo where the person had RoboRepo install its cleanup hook.
  const repo = path.join(tmp, "project");
  h.run("git", "init", "-q", "-b", "main", repo);
  const hook = path.join(repo, ".git", "hooks", "post-merge");
  fs.mkdirSync(path.dirname(hook), { recursive: true });
  fs.writeFileSync(hook, "#!/bin/sh\n# roborepo-worktree-cleanup\ntrue\n", { mode: 0o755 });
  const id = "git:github.com/example/project";
  updateRegistry({
    stateRoot: path.join(h.home, ".roborepo"),
    mutate: (registry) => {
      upsertRepository(registry, { id, kind: "git", displayName: "project" });
      registerLocalRoot(registry, id, { rootId: "root-project" });
      registerLocalRootPath(registry, id, { rootId: "root-project", path: repo });
    },
  });

  h.script("scripts/install/uninstall.sh");
  const after = contents(h.home);
  for (const file of Object.keys(own)) {
    if (/settings\.json|config\.toml|hooks\.json|opencode\.json/.test(file)) continue;
    assert.equal(after[file], own[file], `${file} is as the person left it`);
  }
  const { hooks, ...claude } = JSON.parse(after[".claude/settings.json"]);
  assert.deepEqual(claude, { model: "opus", env: { KEPT: "1" }, permissions: { allow: ["Bash(make *)", "Bash(git add:*)", "Bash(later *)"] }, theme: "dark" }, "Claude's settings hold the person's values, before and after, and not the token they deleted");
  assert.deepEqual(hooks, JSON.parse(own[".claude/settings.json"]).hooks);
  assert.equal(after[".codex/config.toml"], `${own[".codex/config.toml"].replace(/\n\[mcp_servers\.old\]\ncommand = "y"\n/, "")}\n[projects."/x"]\ntrust_level = "trusted"\n`, "Codex's config, with its comment, the person's approval policy, and the later table");
  assert.deepEqual(JSON.parse(after[".codex/hooks.json"]), JSON.parse(own[".codex/hooks.json"]), "Codex's hooks");
  assert.deepEqual(JSON.parse(after[".config/opencode/opencode.json"]), {
    model: "openai/gpt", theme: "dark",
    permissions: [{ action: "shell", resource: "*", effect: "allow" }, { action: "shell", resource: "make *", effect: "deny" }, { action: "shell", resource: "later *", effect: "ask" }, { action: "shell", resource: "git push *", effect: "ask" }],
  }, "OpenCode's config, with rules from before and after the install in the order the person has them");
  assert.equal(after[".roborepo/workspace/packages/mine/notes.md"], "mine\n", "the workspace inside the state folder");
  assert.ok(!fs.existsSync(hook), "the cleanup hook is gone from the repo");
  const kept = new Set([...Object.keys(before), ".roborepo", ".roborepo/workspace", ".roborepo/workspace/packages", ".roborepo/workspace/packages/mine", ".roborepo/workspace/packages/mine/notes.md"]);
  assert.deepEqual(Object.keys(after).filter((file) => !kept.has(file) && !file.startsWith(".roborepo/workspace/")), [], "nothing else is left");
  assert.deepEqual(Object.keys(before).filter((file) => !(file in after)), [], "and nothing of theirs is gone");
}

// --- after a withdraw, the next install backs up the config as it is then ------------------------------------
{
  const h = makeHome("again", { ".config/opencode/opencode.json": json({ model: "first", username: "first" }) });
  const install = () => h.script("scripts/install/main.sh", "--no-presets-onboard", "--on-conflict", "keep");
  h.write(".config/opencode/commands/own.md", "mine\n");
  h.write(".roborepo/workspace/commands/shared.md", "shared\n");
  install();
  h.roborepo("package", "enable", "plan-suite");
  h.run(process.execPath, path.join(repoRoot, "scripts/cli/workspace-resources.mjs"));
  const commands = (folder) => fs.readdirSync(path.join(h.home, folder, "commands"));
  assert.ok(commands(".config/opencode").includes("plan-write.md") && commands(".config/opencode").includes("shared.md"), "package and workspace commands are there to remove");
  h.script("scripts/install/withdraw.sh", "opencode", "--yes");
  assert.deepEqual(commands(".config/opencode"), ["own.md"], "withdraw removes RoboRepo's commands and keeps the person's");
  assert.ok(commands(".claude").includes("plan-write.md"), "from that harness only");
  assert.deepEqual(JSON.parse(h.read(".config/opencode/opencode.json")), { model: "first", username: "first" }, "withdraw gives the config back");
  h.write(".config/opencode/opencode.json", json({ model: "second" }));
  install();
  h.script("scripts/install/uninstall.sh");
  assert.deepEqual(JSON.parse(h.read(".config/opencode/opencode.json")), { model: "second" }, "a config from before the first install does not come back");
  assert.ok(!fs.existsSync(path.join(h.home, ".claude", "commands", "shared.md")), "uninstall removes copies of workspace commands");
  assert.equal(h.read(".roborepo/workspace/commands/shared.md"), "shared\n", "and leaves the originals");
}

// --- a config that had comments at install, and that the person has since made plain JSON ----------------------
{
  const file = ".config/opencode/opencode.json";
  const commented = '{ // mine\n  "model": "first"\n}\n';
  const h = makeHome("commented", { [file]: commented });
  h.script("scripts/install/main.sh", "--no-presets-onboard", "--on-conflict", "keep");
  assert.equal(h.read(file), commented, "install leaves a file with comments alone");
  h.write(file, json({ model: "second", theme: "dark" }));
  h.roborepo("update");
  assert.ok(JSON.parse(h.read(file)).plugins, "once it is plain JSON, update adds RoboRepo's settings");
  h.script("scripts/install/uninstall.sh");
  assert.deepEqual(JSON.parse(h.read(file)), { model: "second", theme: "dark" }, "uninstall keeps what the person has there now");
}

// --- a harness version RoboRepo does not support shares its home with one it does -------------------------------
{
  const h = makeHome("version-1", { ".config/opencode/opencode.json": json({ permission: { bash: "ask" } }), ".roborepo/workspace/skills/mine/SKILL.md": "---\nname: mine\ndescription: mine\n---\n" }, { ...STUB_VERSIONS, opencode: "1.19.6" });
  const opencodeHome = () => contents(path.join(h.home, ".config", "opencode"));
  const before = opencodeHome();
  installEverything(h);
  h.script("scripts/install/repair.sh");
  h.run(process.execPath, path.join(repoRoot, "scripts/cli/workspace-resources.mjs"));
  // Not `mcp add`, which also records the server in this checkout.
  h.run(process.execPath, "--input-type=module", "-e", `
    const { ensureConfigFileMcp } = await import(${JSON.stringify(new URL("../cli/mcp-config-file.mjs", import.meta.url).href)});
    const { getHarnessProvider } = await import(${JSON.stringify(new URL("../harnesses/registry.mjs", import.meta.url).href)});
    ensureConfigFileMcp(getHarnessProvider("opencode"), { name: "x", commandOrUrl: "https://example.com/mcp", args: [] });`);
  assert.deepEqual(opencodeHome(), before, "install, packages, update, repair, and an MCP server leave OpenCode 1.x alone");
  assert.ok(fs.existsSync(path.join(h.home, ".claude", "skills", "mine")), "while the other harnesses are set up");
}

// --- taking settings out of one config ---------------------------------------------------------------------
{
  const ours = [json({ env: { A: "1" }, list: ["x", "y"], on: true, nested: { only: ["ours"] } })];
  // RoboRepo adds its values to the original, and replaces `on`.
  const applied = (original) => json({ ...original, env: { A: "1" }, list: ["x", "y"], on: true });
  const withdraw = (current, original = null) => withdrawJsonConfig(json(current), { ours, original: original && json(original), applied: applied(original) });
  assert.equal(withdraw({ env: { A: "1" }, list: ["y", "x"], on: true, nested: { only: ["ours"] } }), "", "a file that is all RoboRepo's goes");
  assert.deepEqual(JSON.parse(withdraw({ env: { A: "2" }, list: ["x", "mine"], on: true })), { env: { A: "2" }, list: ["mine"] }, "a value the person changed stays");
  assert.deepEqual(JSON.parse(withdraw({ list: ["x", "y"], on: true, mine: 1 }, { list: ["x"], on: false })), { list: ["x"], on: false, mine: 1 }, "a value RoboRepo replaced comes back");
  assert.deepEqual(JSON.parse(withdraw({ list: ["x", "y"], on: true, b: 2 }, { a: 1, b: 1, on: false })), { b: 2, on: false }, "a value the person deleted or changed since does not");
  assert.deepEqual(JSON.parse(withdraw({ empty: {}, allow: ["Bash(roborepo x:*)", "Read(~/.roborepo/scratch/**)", "Bash(cd ~/projects/roborepo)"] })), { empty: {}, allow: ["Bash(cd ~/projects/roborepo)"] }, "rules of an older release go, a person's path that names the project stays");
  const workspace = {
    mcp: { servers: { mine: { command: ["node", "/Users/me/.roborepo/workspace/server.js"] }, odd: { command: "node", args: ["/Users/me/.roborepo/hooks/x.js", "--port"] } } },
    hooks: { Stop: [{ hooks: [{ type: "command", command: "~/.roborepo/workspace/done.sh" }] }] },
  };
  assert.deepEqual(JSON.parse(withdraw({ ...workspace, allow: ["Read(~/.roborepo/workspace-old/**)"] })), workspace, "entries that point into the person's workspace stay, and no command loses a word");
  const inOrder = (current, original) => withdrawJsonConfig(json(current), { ours, original: json(original), applied: json(original), ordered: ["rules"] });
  assert.deepEqual(JSON.parse(inOrder({ rules: ["b", "a"] }, { rules: ["a", "b"] })), { rules: ["b", "a"] }, "an ordered list keeps the person's new order");
  assert.equal(inOrder({}, { rules: ["a"] }), "", "one the person deleted stays deleted");
  assert.equal(inOrder({ rules: [] }, { rules: [] }), json({ rules: [] }), "and one they left empty stays");
  assert.equal(withdrawJsonConfig("{ // mine\n}", { ours }), null, "a file that is not plain JSON is left to the person");

  // A command's words keep the person's order and repeats: each list is one value.
  const server = (words) => ({ mcp: { servers: { mine: { command: words } } } });
  const keep = (current, original, ownText = json({})) => JSON.parse(withdrawJsonConfig(json(current), { ours: [ownText], original: json(original), applied: json(original) }));
  assert.deepEqual(keep(server(["node", "b.js", "a.js"]), server(["node", "a.js", "b.js"])), server(["node", "b.js", "a.js"]), "reordered arguments stay as the person put them");
  assert.deepEqual(keep(server(["x", "--flag", "1", "--flag", "2"]), server(["x", "--flag", "1"])), server(["x", "--flag", "1", "--flag", "2"]), "a repeated argument stays");
  assert.deepEqual(keep(server(["node", ["a", "b"]]), server(["node", ["b", "a"]])), server(["node", ["a", "b"]]), "a nested list is part of the one value");
  assert.deepEqual(keep(server(["npx", "-y", "pkg", "--opt"]), {}, json(server(["npx", "-y", "pkg"]))), server(["npx", "-y", "pkg", "--opt"]), "a person's edit of a RoboRepo server keeps every word");

  const toml = ['model = "a"\n# ours\n[t]\nk = [\n  "x",\n]\n'];
  assert.equal(withdrawCodexConfig(toml[0], { ours: toml }), "");
  assert.equal(withdrawCodexConfig('model = "b"\n# ours\n# mine\n[t]\nk = [\n  "x",\n]\nmine = 1\n\n[empty]\n', { ours: toml }), 'model = "b"\n# mine\n\n[t]\nmine = 1\n\n[empty]\n', "changed values, comments, and tables of the person's stay");
}

console.log("uninstall: nothing of RoboRepo's is left on any harness, and the person's files, settings, and workspace stay");
