#!/usr/bin/env node
// How the telemetry report names repositories: every worktree of one repository counts as that
// repository, under its registry display name, and two repositories never share a name.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { analyzeTelemetry } from "../cli/telemetry-analyze.mjs";
import { repositoryNames } from "../cli/telemetry-repository.mjs";
import { REGISTRY_VERSION, defaultRegistry, registryPathFor, setAlias, upsertRepository, writeRegistry } from "../../modules/repositories/registry.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const BASE = Date.parse("2026-11-20T00:00:00.000Z");
const TOOL_ID = "git:github.com/acme/tool";
const CHECKOUTS = ["tool", "tool-fix-login", "tool-new-page"];
let clock = 0;

testWorktreesCountAsOneRepository();
testRepositoriesWithOneDisplayNameStayApart();
testDisambiguatedNamesNeverCollide();
testAliasedIdCountsUnderItsTarget();
testLoopNamesTheRepositoryItRanIn();
testRepositoriesOutsideTheRegistry();
testFilteredReportKeepsTheNames();
testTextReportNamesRepositories();
testTextReportSurvivesACorruptRegistry();
testReportSurvivesAMalformedRepositoryId();
testReportLeavesAnOutdatedRegistryAlone();
testJsonReportNamesRepositories();
console.log("telemetry repository names checks passed");

function testWorktreesCountAsOneRepository() {
  const events = checkoutEvents();
  const report = analyzeTelemetry(events, { repositoryNameOf: repositoryNames(events, toolRegistry()) });
  const tokens = report.sessions.reduce((sum, session) => sum + session.total_tokens, 0);
  assert.deepEqual(report.top_repos, [{ key: "Tool", captures: events.length, tokens }]);
  assert.equal(report.sessions.length, CHECKOUTS.length);
  for (const [section, rows] of Object.entries({
    sessions: report.sessions, spikes: report.spikes, loops: report.loops, read_warnings: report.read_warnings,
  })) {
    assert.ok(rows.length > 0, `the fixture produces ${section}`);
    assert.deepEqual([...new Set(rows.map((row) => row.repo))], ["Tool"], `${section} name the repository`);
  }
  assert.ok(report.spike_causes.length > 0, "the fixture produces spike causes");
  assert.deepEqual([...new Set(report.spike_causes.map((row) => row.worst_repo))], ["Tool"]);
}

function testRepositoriesWithOneDisplayNameStayApart() {
  const other = "git:github.com/globex/tool";
  const differentOwners = registryOf([TOOL_ID, "tool", "https://github.com/acme/tool"], [other, "tool", "https://github.com/globex/tool"]);
  const events = [capture("a", { id: TOOL_ID }), capture("b", { id: other })];
  assert.deepEqual(topRepos(events, differentOwners), ["tool (acme)", "tool (globex)"]);

  const sameOwner = "git:gitlab.com/acme/tool";
  const registry = registryOf([TOOL_ID, "tool", "https://github.com/acme/tool"], [sameOwner, "tool", "https://gitlab.com/acme/tool"]);
  const keys = [TOOL_ID, sameOwner].map((id) => `tool (${registry.repositories[id].urlKey})`);
  assert.deepEqual(topRepos([capture("a", { id: TOOL_ID }), capture("b", { id: sameOwner })], registry), keys.sort());

  const unregistered = [capture("a", { id: TOOL_ID }), capture("b", { id: sameOwner })];
  assert.deepEqual(topRepos(unregistered), [`tool (${TOOL_ID})`, `tool (${sameOwner})`], "outside the registry the ID is the key");
}

function testDisambiguatedNamesNeverCollide() {
  const globex = "git:github.com/globex/tool";
  const literal = "git:github.com/initech/literal";
  const literalId = "git:github.com/initech/literal-id";
  const registry = registryOf(
    [TOOL_ID, "tool", "https://github.com/acme/tool"], [globex, "tool", "https://github.com/globex/tool"],
    [literal, "tool (acme)"], [literalId, `tool (${TOOL_ID})`],
  );
  const names = topRepos([TOOL_ID, globex, literal, literalId].map((id, index) => capture(`s${index}`, { id })), registry);
  assert.equal(new Set(names).size, 4, `four repositories have four names: ${names}`);

  const named = topRepos([capture("a", { id: literal }), capture("b", { folder: "scratch" })], registryOf([literal, "no repo"]));
  assert.equal(new Set(named).size, 2, "a repository called 'no repo' is not merged with events outside any repository");
  assert.ok(named.includes("no repo"));
}

function testAliasedIdCountsUnderItsTarget() {
  const oldId = "git:github.com/acme/old-tool";
  const registry = toolRegistry();
  setAlias(registry, oldId, TOOL_ID);
  assert.deepEqual(topRepos([capture("a", { id: TOOL_ID }), capture("b", { id: oldId, folder: "old-tool" })], registry), ["Tool"]);
}

// A session can move to another repository before the loop starts.
function testLoopNamesTheRepositoryItRanIn() {
  const repeat = { tool: { name: "Bash", is_mcp: false, command_hash: "same" } };
  const events = [
    capture("moved", { id: "git:github.com/acme/start" }),
    ...Array.from({ length: 10 }, (_, index) => capture("moved", { id: TOOL_ID, total: 2_000 + index, ...repeat })),
  ];
  assert.deepEqual(analyzeTelemetry(events).loops.map((row) => row.repo), ["tool"]);
}

function testRepositoriesOutsideTheRegistry() {
  const events = [
    capture("git", { id: "git:github.com/acme/widget", folder: "widget-worktree" }),
    capture("local", { id: "local:0123456789abcdef", folder: "sketches" }),
    capture("none-1", { folder: "downloads" }),
    capture("none-2", { folder: "desktop" }),
  ];
  assert.deepEqual(topRepos(events, toolRegistry()), ["no repo", "sketches", "widget"]);
  assert.deepEqual(topRepos(events), ["no repo", "sketches", "widget"], "a report with no registry names them the same");
}

// A name is settled over all the events, so narrowing a report does not rename its repositories.
function testFilteredReportKeepsTheNames() {
  const events = [capture("a", { id: TOOL_ID }), capture("b", { id: "git:github.com/globex/tool" })];
  const report = analyzeTelemetry(events, { cohortFilter: { repository_ids: [TOOL_ID] } });
  assert.deepEqual(report.top_repos.map((row) => row.key), ["tool (acme)"]);
}

function testTextReportNamesRepositories() {
  // An event with no token counts is in the `repos:` counts only.
  const events = [...checkoutEvents(), { ...capture("quiet", { id: TOOL_ID, folder: "tool-quiet" }), tokens: null }];
  const { stdout } = runReport(events, { registry: toolRegistry() });
  assert.deepEqual(sectionRows(stdout, "repos"), [["Tool", String(events.length)]]);
  for (const folder of [...CHECKOUTS.slice(1), "tool-quiet"]) assert.ok(!stdout.includes(folder), `${folder} is not printed`);
}

function testTextReportSurvivesACorruptRegistry() {
  const events = checkoutEvents();
  const { stdout } = runReport(events, { registryText: "{ not json" });
  assert.deepEqual(sectionRows(stdout, "repos"), [["tool", String(events.length)]], "the ID still names the repository");
}

// The spool keeps any row that parses, so one bad row would otherwise fail every later report.
function testReportSurvivesAMalformedRepositoryId() {
  const { stdout } = runReport([capture("good", { id: TOOL_ID }), capture("bad", { id: 42 })], {});
  assert.deepEqual(sectionRows(stdout, "repos").sort(), [["no repo", "1"], ["tool", "1"]]);
}

// Other readers replace a registry from an older version with an empty one. A report only reads.
function testReportLeavesAnOutdatedRegistryAlone() {
  const registryText = JSON.stringify({ ...toolRegistry(), version: REGISTRY_VERSION - 1 });
  for (const args of [[], ["--format", "json"]]) {
    assert.equal(runReport(checkoutEvents(), { registryText, args }).registryAfter, registryText);
  }
}

function testJsonReportNamesRepositories() {
  const { stdout } = runReport(checkoutEvents(), { registry: toolRegistry(), args: ["--format", "json"] });
  const report = JSON.parse(stdout);
  assert.ok(report.read_warnings.length > 0);
  assert.deepEqual([...new Set(report.read_warnings.map((row) => row.repo))], ["Tool"]);
  const { evidence } = report.insights.find((action) => action.kind === "repeated_commands");
  assert.match(evidence, /longest: Bash in Tool\)/);
}

// One session per checkout. Each repeats one command ten times, reads a large document, and ends
// with a jump big enough to be a spike.
function checkoutEvents() {
  return CHECKOUTS.flatMap((folder) => {
    let total = 0;
    const next = (tokens, extra) => capture(`session-${folder}`, { id: TOOL_ID, folder, total: (total += tokens), ...extra });
    return [
      ...Array.from({ length: 10 }, () => next(1_000, { tool: { name: "Bash", is_mcp: false, command_hash: "same" } })),
      next(1_000, { tool: { name: "Read", is_mcp: false, file_ext: ".md", file_path_hash: "guide" }, last_result: { tool: "Read", chars: 25_000, is_error: false } }),
      next(900_000, {}),
    ];
  });
}

function capture(session, { id = null, folder = "tool", total = 1_000, ...extra } = {}) {
  clock += 1;
  return {
    schema: 3, harness: "claude", event: "PostToolUse", session_id: session,
    capture_id: `cap_${String(clock).padStart(16, "0")}`,
    ts: new Date(BASE + clock * 1000).toISOString(),
    repo: { label: folder, repository_id: id },
    tool: { name: "Edit", is_mcp: false },
    tokens: { total, input: total, output: 0, cache_creation: 0, cache_read: 0 },
    ...extra,
  };
}

function topRepos(events, registry) {
  return analyzeTelemetry(events, { repositoryNameOf: repositoryNames(events, registry) }).top_repos.map((row) => row.key).sort();
}

function toolRegistry() {
  return registryOf([TOOL_ID, "Tool", "https://github.com/acme/tool"]);
}

function registryOf(...records) {
  const registry = defaultRegistry();
  for (const [id, displayName, providerUrl] of records) upsertRepository(registry, { id, kind: "git", displayName, providerUrl });
  return registry;
}

// `roborepo telemetry report` as a user runs it, over a state folder of its own.
function runReport(events, { registry, registryText, args = [] }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-telemetry-repository-names-"));
  try {
    const stateRoot = path.join(tmp, ".roborepo");
    const spool = path.join(stateRoot, "telemetry", "spool");
    fs.mkdirSync(spool, { recursive: true });
    fs.writeFileSync(path.join(spool, "claude.jsonl"), events.map((event) => `${JSON.stringify(event)}\n`).join(""));
    if (registry) writeRegistry({ stateRoot, registry });
    if (registryText) {
      fs.mkdirSync(path.dirname(registryPathFor(stateRoot)), { recursive: true });
      fs.writeFileSync(registryPathFor(stateRoot), registryText);
    }
    const result = spawnSync(process.execPath, [path.join(repoRoot, "scripts/cli/main.mjs"), "telemetry", "report", ...args], {
      encoding: "utf8", env: { ...process.env, HOME: tmp, ROBOREPO_STATE_ROOT: stateRoot },
    });
    assert.equal(result.status, 0, result.stderr);
    return { ...result, registryAfter: registryText && fs.readFileSync(registryPathFor(stateRoot), "utf8") };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// The [name, count] rows printed under one heading of the text report.
function sectionRows(stdout, heading) {
  const lines = stdout.split("\n");
  const start = lines.findIndex((line) => line.startsWith(`${heading}:`));
  assert.notEqual(start, -1, `the report prints ${heading}:\n${stdout}`);
  const rows = lines.slice(start + 1);
  return rows.slice(0, rows.findIndex((line) => !line.startsWith("  "))).map((line) => {
    const words = line.trim().split(/\s+/);
    const count = words.find((word) => /^\d+$/.test(word));
    return [words.filter((word) => word !== count).join(" "), count];
  });
}
