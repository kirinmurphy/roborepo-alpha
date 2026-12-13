#!/usr/bin/env node
// Turning the case-study package on asks for the case study folder: the enable result lists the
// setup while no folder is set (single, recommended, and bulk enables, and the portal's responses);
// an interactive terminal asks, asks again after a refused folder, and saves; a pipe asks nothing
// and prints the command; the first-run wizard prints that command; and the portal's folder route
// saves a valid folder, refuses a bad one writing nothing, and sits behind the portal's token.
//
// The package modules read their state roots when imported, so the checks run in a child process
// whose HOME and ROBOREPO_STATE_ROOT point at a temporary home.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const self = fileURLToPath(import.meta.url);
const cli = path.join(path.dirname(self), "../cli/main.mjs");
const FOLDER = "~/notes/{repo}";

if (process.env.PACKAGE_SETUP_CHILD) await childChecks();
else parentChecks();

function parentChecks() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-package-setup-"));
  const stateRoot = path.join(home, ".roborepo");
  fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
  fs.mkdirSync(path.join(home, ".codex"), { recursive: true });
  fs.mkdirSync(path.join(home, "notes"));
  fs.writeFileSync(path.join(home, ".claude", "settings.json"), "{}");
  fs.writeFileSync(path.join(home, ".codex", "config.toml"), "");
  const env = { ...process.env, HOME: home, ROBOREPO_STATE_ROOT: stateRoot, SKIP_MCP: "1" };
  const settingsFile = path.join(stateRoot, "case-study", "settings.json");
  const roborepo = (...args) => spawnSync(process.execPath, [cli, ...args], { env, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });
  try {
    // setDefaultDestination: the folder above {repo} must exist; nothing is written on a refusal.
    const child = spawnSync(process.execPath, [self], { env: { ...env, PACKAGE_SETUP_CHILD: "1" }, encoding: "utf8" });
    assert.equal(child.status, 0, `in-process checks\n${child.stdout}\n${child.stderr}`);
    process.stdout.write(child.stdout);

    // A pipe is not a terminal: the enable asks nothing and prints the command instead.
    fs.rmSync(settingsFile, { force: true });
    roborepo("package", "disable", "case-study-pack");
    const piped = roborepo("package", "enable", "case-study-pack");
    assert.equal(piped.status, 0, piped.stderr);
    assert.match(piped.stdout, /Case study folder not set\. Set it with: roborepo case-study config --destination "<folder>\/\{repo\}"/, "a piped enable prints the command");
    assert.doesNotMatch(piped.stdout, /blank to skip/, "and asks nothing");
    assert.equal(fs.existsSync(settingsFile), false, "and saves nothing");
    const dryRun = roborepo("package", "enable", "case-study-pack", "--dry-run");
    assert.equal(dryRun.status, 0, dryRun.stderr);
    assert.doesNotMatch(dryRun.stdout, /Case study folder/, "a dry run enables nothing, so it neither asks nor prints");

    // A setup writes the user's own settings, so a package RoboRepo does not ship may not declare one.
    const workspace = path.join(home, "workspace");
    fs.mkdirSync(path.join(workspace, "packages", "local-setup"), { recursive: true });
    fs.writeFileSync(path.join(workspace, "packages", "local-setup", "package.config.json"), JSON.stringify({
      schemaVersion: 1, id: "local-setup", label: "Local Setup", description: "Declares a setup.",
      setup: { kind: "folder", setting: "case-study.destination", label: "Folder", reason: "Why.", command: "roborepo case-study config" },
      presentation: { category: "code-conventions" }, resources: [],
    }));
    const local = spawnSync(process.execPath, [cli, "package", "list"], { env: { ...env, ROBOREPO_WORKSPACE_ROOT: workspace }, encoding: "utf8" });
    assert.match(local.stderr, /local-setup: only a built-in package may declare a setup/, `a workspace package's setup is refused\n${local.stdout}`);
    console.log("ok: package setup (case study folder on enable)");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

async function childChecks() {
  const home = process.env.HOME;
  const stateRoot = process.env.ROBOREPO_STATE_ROOT;
  const settingsFile = path.join(stateRoot, "case-study", "settings.json");
  const stored = () => (fs.existsSync(settingsFile) ? JSON.parse(fs.readFileSync(settingsFile, "utf8")).destination ?? null : null);
  const clearFolder = () => fs.rmSync(settingsFile, { force: true });
  const { setDefaultDestination } = await import("../../modules/case-study/index.mjs");
  const { enablePackage, disablePackage, enablePackageCommand } = await import("../cli/packages.mjs");
  const { mutatePackage } = await import("../cli/config-mutate.mjs");
  const { applyBulkPackageChange } = await import("../cli/config-bulk.mjs");
  const { applyWizardChanges } = await import("../cli/presets.mjs");
  const setupIds = (result) => (result.setup || []).map((entry) => `${entry.packageId}:${entry.id}`);
  const quietly = async (run) => {
    const lines = [];
    const [log, warn] = [console.log, console.warn];
    console.log = (...args) => lines.push(args.join(" "));
    console.warn = () => {};
    try {
      await run();
    } finally {
      [console.log, console.warn] = [log, warn];
    }
    return lines;
  };
  // Stands in for the terminal: answers in order, blank once they run out, and records each question.
  const fakeTerminal = (answers) => {
    const questions = [];
    return { questions, ask: async (question) => (questions.push(question), answers.shift() ?? ""), close() {} };
  };

  // ---- setDefaultDestination
  fs.writeFileSync(path.join(home, "notes", "article.md"), "");
  for (const [value, pattern] of [["notes/{repo}", /absolute path or start with ~\//], ["~/missing/{repo}", /The folder .*missing does not exist/], ["~/missing/all", /The folder .*missing does not exist/], ["~/notes/article.md", /article\.md is a file, not a folder/]]) {
    assert.throws(() => setDefaultDestination(stateRoot, value, { home }), pattern, `${value} is refused`);
    assert.equal(fs.existsSync(settingsFile), false, `${value}: nothing written`);
  }
  setDefaultDestination(stateRoot, "~/notes/cs-{repo}", { home });
  assert.equal(stored(), "~/notes/cs-{repo}", "{repo} inside a name needs only the folder that name is in");
  setDefaultDestination(stateRoot, "~/notes/all", { home });
  assert.equal(stored(), "~/notes/all", "without {repo}, the folder's parent must exist");
  clearFolder();

  // ---- the enable result's setup list
  let result;
  await quietly(async () => { result = await enablePackage(["case-study-pack"]); });
  assert.deepEqual(setupIds(result), ["case-study-pack:case-study.destination"], "enabling case-study-pack with no folder lists its setup");
  await quietly(async () => { result = await enablePackage(["case-study-pack", "--dry-run"]); });
  assert.deepEqual(setupIds(result), [], "a dry run lists none");
  await quietly(async () => { result = await enablePackage(["technical-writing"]); });
  assert.deepEqual(setupIds(result), [], "a package without a setup lists none");
  await quietly(() => disablePackage(["case-study-pack"]));
  await quietly(async () => { result = await mutatePackage("case-study-pack", true); });
  assert.deepEqual(setupIds(result), ["case-study-pack:case-study.destination"], "the portal's single enable passes it on");
  await quietly(() => disablePackage(["case-study-pack"]));
  await quietly(async () => { result = await applyBulkPackageChange(["case-study-pack", "skill-write"], true); });
  assert.deepEqual(setupIds(result), ["case-study-pack:case-study.destination"], "a bulk enable passes it on once");
  setDefaultDestination(stateRoot, FOLDER, { home });
  await quietly(async () => { result = await enablePackage(["case-study-pack"]); });
  assert.deepEqual(setupIds(result), [], "with a folder set, enabling lists none");
  clearFolder();

  // ---- the terminal asks, asks again after a refusal, and saves
  await quietly(() => disablePackage(["case-study-pack"]));
  let terminal = fakeTerminal(["notes/{repo}", "~/missing/{repo}", FOLDER]);
  let lines = await quietly(() => enablePackageCommand(["case-study-pack"], { prompter: terminal }));
  assert.equal(terminal.questions.filter((question) => question.startsWith("Case study folder")).length, 3, "asked again after each refused folder");
  assert.ok(lines.some((line) => /does not exist/.test(line)), "the refusal says why");
  assert.equal(stored(), FOLDER, "the accepted folder is saved");
  clearFolder();

  terminal = fakeTerminal([""]);
  lines = await quietly(() => enablePackageCommand(["case-study-pack"], { prompter: terminal }));
  assert.equal(stored(), null, "a blank answer skips");
  assert.ok(lines.some((line) => /Skipped\. Set it later with: roborepo case-study config/.test(line)), "and names the command for later");

  // Accepting case-study-pack as the plan suite's recommendation asks for the folder after the offer.
  await quietly(() => disablePackage(["case-study-pack"]));
  terminal = fakeTerminal(["y", FOLDER]);
  await quietly(() => enablePackageCommand(["plan-suite"], { prompter: terminal }));
  assert.match(terminal.questions[0], /Also enable recommended package .*case-study-pack/, "the recommendation is offered first");
  assert.match(terminal.questions[1], /^Case study folder \(blank to skip\)/, "then the folder is asked for");
  assert.equal(stored(), FOLDER, "and saved");
  clearFolder();
  await quietly(() => disablePackage(["plan-suite"]));

  // ---- the first-run wizard prints the command when it turned the package on with no folder
  await quietly(() => disablePackage(["case-study-pack"]));
  const wizardStep = () => [{
    title: "Writing Assistants",
    items: [{ label: "case-study-pack", active: true, wasActive: false, toggleable: true, section: { category: "Writing Assistants" }, item: { id: "case-study-pack", toggle: "package" } }],
  }];
  lines = await quietly(() => applyWizardChanges(wizardStep()));
  assert.ok(lines.includes('Case study folder not set. Set it with: roborepo case-study config --destination "<folder>/{repo}"'), `the wizard prints the command\n${lines.join("\n")}`);
  await quietly(() => disablePackage(["case-study-pack"]));
  setDefaultDestination(stateRoot, FOLDER, { home });
  lines = await quietly(() => applyWizardChanges(wizardStep()));
  assert.ok(!lines.some((line) => line.startsWith("Case study folder")), "and not once a folder is set");
  clearFolder();

  await portalRouteChecks({ stored, settingsFile });
  console.log("ok: case study folder asked for on enable (result, terminal, wizard, portal route)");
}

async function portalRouteChecks({ stored, settingsFile }) {
  const { startPortalServer } = await import("../cli/portal-server.mjs");
  const log = console.log;
  console.log = () => {};
  const { port, server } = await new Promise((resolve) => {
    const started = startPortalServer({ port: 0, onListening: (actual) => resolve({ port: actual, server: started }) });
  }).finally(() => { console.log = log; });
  const request = (pathname, { method = "GET", headers = {}, body } = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: pathname, method, headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...headers } }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { text += chunk; });
      res.on("end", () => resolve({ status: res.statusCode, text }));
    });
    req.on("error", reject);
    req.end(body);
  });
  try {
    const page = await request("/agents");
    const token = /name="cli-portal-token" content="([^"]+)"/.exec(page.text)?.[1];
    assert.ok(token, "the Agents page carries the portal token");
    const post = (body, headers = { "X-Cli-Portal-Token": token }) => request("/api/config/packages/setup", { method: "POST", headers, body });
    const save = (value, packageId = "case-study-pack") => JSON.stringify({ packageId, value });

    const untokened = await post(save(FOLDER), {});
    assert.equal(untokened.status, 403, "a POST without the portal token is refused");
    const foreign = await post(save(FOLDER), { "X-Cli-Portal-Token": token, Origin: "https://example.com" });
    assert.equal(foreign.status, 403, "a POST from another origin is refused");
    for (const [body, status, pattern] of [
      [save("notes/{repo}"), 400, /absolute path/],
      [save("~/missing/{repo}"), 400, /does not exist/],
      [save(FOLDER, "code-style"), 404, /code-style has no setup/],
      [JSON.stringify({ destination: FOLDER }), 400, /expected \{ packageId: string, value: string \}/],
      ["{not json", 400, /invalid JSON body/],
    ]) {
      const refused = await post(body);
      assert.equal(refused.status, status, `${body} is refused`);
      assert.match(JSON.parse(refused.text).error, pattern, `${body}: the reason`);
      assert.equal(fs.existsSync(settingsFile), false, `${body}: nothing written`);
    }
    const saved = await post(save(FOLDER));
    assert.equal(saved.status, 200, saved.text);
    assert.equal(JSON.parse(saved.text).value, FOLDER, "the response gives the stored value");
    assert.equal(stored(), FOLDER, "a valid folder is saved");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}
