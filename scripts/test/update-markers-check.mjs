#!/usr/bin/env node
// Which rule and skill changes `roborepo update` records for telemetry, and that recording one
// cannot fail the update. The full command runs in test-cli.sh.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-update-markers-")));
process.env.HOME = tmp;
process.env.ROBOREPO_STATE_ROOT = path.join(tmp, ".roborepo");
const { largeTextChanges, measureInstalledText, recordUpdateMarkers } = await import("../cli/update-markers.mjs");
const { createMarker, isGitRoot, listMarkers } = await import("../cli/telemetry-markers.mjs");

// One estimated token is four characters.
const tokens = (count) => "x".repeat(count * 4);
const section = (heading, count) => `## ${heading}\n${tokens(count)}\n`;
const installed = ({ packages = ["core"], rules = section("Core", 3000), harnesses = null, skills = {} } = {}) => ({
  packages,
  harnesses: harnesses ?? [{ harness: "claude", rules, skills: Object.keys(skills) }],
  skills: Object.fromEntries(Object.entries(skills).map(([name, [description, count]]) => [name, { description, tokens: count }])),
});
const titles = (before, after) => largeTextChanges(installed(before), installed(after)).map((change) => change.title);

try {
  testAlwaysLoadedText();
  testHarnesses();
  testPackagesAddedOrRemoved();
  testSkills();
  testMeasuresWhatIsInstalled();
  await testRecording();
  await testCommit();
  testSupersedingKeepsTheTime();
  testOnlyAChangeSupersedes();
  console.log("update markers checks passed");
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

function testAlwaysLoadedText() {
  assert.deepEqual(titles({}, {}), [], "nothing changed");
  const rules = (first, second) => ({ rules: section("Kept", first) + section("Trimmed", second) });
  assert.deepEqual(titles(rules(1000, 1000), rules(1000, 501)), [], "499 tokens is small");
  assert.equal(titles(rules(1000, 1000), rules(1000, 500)).length, 1, "500 is large");
  assert.equal(titles(rules(1000, 500), rules(1000, 1000)).length, 1, "so is growth");
  assert.deepEqual(titles(rules(1000, 1000), rules(400, 1600)), [], "text that moves about leaves the size alone");

  const [change] = largeTextChanges(installed(rules(1000, 1000)), installed(rules(1000, 200)));
  assert.match(change.title, /^Always-loaded text 2,00\d → 1,20\d tokens \(roborepo update\)$/);
  assert.match(change.description, /Rule sections changed: Trimmed\./);
  assert.ok(!("session_skill" in change), "always-loaded text reaches every session");

  const fenced = (count) => ({ rules: `${section("Core", 10)}\`\`\`md\n## Example\n\`\`\`\n${tokens(count)}` });
  assert.match(largeTextChanges(installed(fenced(1000)), installed(fenced(100)))[0].description, /changed: Core\./, "a heading in a code block starts no section");

  const nested = (count) => ({ rules: `${section("Core", 10)}\`\`\`\`md\n\`\`\`js\n## Example\n\`\`\`\n\`\`\`\`\n${tokens(count)}` });
  assert.match(largeTextChanges(installed(nested(1000)), installed(nested(100)))[0].description, /changed: Core\./, "nor one in a longer block that shows a shorter fence");

  const block = (rules) => ({ rules: `<!-- BEGIN managed:x -->\n${rules}<!-- END managed:x -->\n\nThe user's own text.\n` });
  const [added] = largeTextChanges(installed(block(section("Kept", 10))), installed(block(`${section("Kept", 10)}\n${section("Last", 900)}`)));
  assert.match(added.description, /changed: Last\./, "neither the end of the block nor the blank line between rules is part of a rule");

  const described = (count) => ({ skills: { a: [tokens(count), 10], b: ["same", 10] } });
  const [byDescription] = largeTextChanges(installed(described(900)), installed(described(100)));
  assert.match(byDescription.description, /Skill descriptions changed: a\./, "descriptions are loaded at every start");
  assert.deepEqual(titles({ skills: {} }, described(900)), [], "a new skill is not a change to one");
}

function testHarnesses() {
  const rows = (...harnesses) => ({ harnesses: harnesses.map(([harness, count]) => ({ harness, rules: count == null ? null : section("Core", count), skills: [] })) });
  assert.deepEqual(titles(rows(["claude", null]), rows(["claude", 3000])), [], "a harness the update set up");
  assert.deepEqual(titles(rows(), rows(["claude", 3000])), [], "or that was unknown before");
  assert.deepEqual(titles(rows(["claude", 3000]), rows(["claude", null])), []);
  const changes = largeTextChanges(installed(rows(["claude", 3000], ["codex", 3000], ["opencode", 3000])), installed(rows(["claude", 2400], ["codex", 2000], ["opencode", 2900])));
  assert.equal(changes.length, 1, "one marker for every harness");
  assert.match(changes[0].title, /3,00\d → 2,00\d/, "titled by the harness that changed most");
  assert.match(changes[0].description, /codex 3,00\d → 2,00\d; claude 3,00\d → 2,40\d\./);
  assert.doesNotMatch(changes[0].description, /opencode/);

  const linked = (count) => ({ ...installed({ skills: { elsewhere: [tokens(count), 10] } }), harnesses: [{ harness: "claude", rules: section("Core", 10), skills: [] }] });
  assert.deepEqual(largeTextChanges(linked(900), linked(100)), [], "a harness loads only the descriptions of its own skills");
}

function testPackagesAddedOrRemoved() {
  const core = (count) => section("Core", count);
  const withPackage = (count) => ({ packages: ["core", "extra"], rules: core(count) + section("Extra", 900) });
  const without = (count) => ({ packages: ["core"], rules: core(count) });
  assert.deepEqual(titles(without(3000), withPackage(3000)), [], "a package turned on is not a rule change");
  assert.deepEqual(titles(withPackage(3000), without(3000)), [], "nor is one turned off");
  assert.match(titles(without(3000), withPackage(2000))[0], /3,00\d → 2,00\d/, "a shared section that also changed is, without the package's text");
  const swapped = (id) => ({ packages: ["core", id], rules: core(3000) + section(id, id === "small" ? 10 : 900) });
  assert.deepEqual(titles(swapped("small"), swapped("large")), [], "nor is one swapped for another");
  assert.equal(titles({ rules: core(3000) }, { rules: core(3000) + section("New rule", 900) }).length, 1, "with the same packages, a new section is a change");
}

function testSkills() {
  const skill = (count) => ({ skills: { "code-style": ["d", count] } });
  assert.deepEqual(titles(skill(2600), skill(1900)), ["Skill code-style 2,600 → 1,900 tokens (roborepo update)"]);
  assert.equal(largeTextChanges(installed(skill(2600)), installed(skill(1900)))[0].session_skill, "code-style");
  assert.deepEqual(titles(skill(1000), skill(501)), [], "499 tokens is small, whatever the share");
  assert.equal(titles(skill(1000), skill(500)).length, 1);
  assert.deepEqual(titles(skill(6000), skill(5401)), [], "599 tokens is under a tenth of 6,000");
  assert.equal(titles(skill(6000), skill(5400)).length, 1);
  assert.deepEqual(titles(skill(null), skill(3000)), [], "a size that could not be read before");
  assert.deepEqual(titles(skill(3000), skill(null)), [], "or after");
  assert.deepEqual(titles({}, skill(3000)), [], "an added skill");
  assert.deepEqual(titles(skill(3000), {}), [], "a removed one");
}

function writeSkill(name, files) {
  const dir = path.join(process.env.ROBOREPO_STATE_ROOT, "skills", name);
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
}

function testMeasuresWhatIsInstalled() {
  const rulesFile = path.join(tmp, "RULES.md");
  fs.writeFileSync(rulesFile, `# Generated Harness Rules\n\n${section("Core", 10)}`);
  const ownFile = path.join(tmp, "OWN.md");
  fs.writeFileSync(ownFile, "## My rules\n\nBe kind.\n");
  const manifest = "---\nname: Other Name\ndescription: >\n  Folded\n  text\n---\n";
  writeSkill("a-skill", { "SKILL.md": manifest, "references/more.md": tokens(100), "scripts/run.sh": tokens(5000) });
  writeSkill("crlf", { "SKILL.md": manifest.replaceAll("\n", "\r\n") });
  writeSkill("damaged", { "SKILL.md": manifest });
  fs.symlinkSync(path.join(tmp, "missing"), path.join(process.env.ROBOREPO_STATE_ROOT, "skills", "damaged", "gone.md"));
  const measured = measureInstalledText([{ harness: "opencode", rulesFile: ownFile, skills: [] }, { harness: "claude", rulesFile, skills: ["a-skill"] }, { harness: "codex", rulesFile: path.join(tmp, "missing"), skills: [] }]);
  assert.equal(measured.skills.crlf.description, "Folded text", "Windows line endings hide no description");
  delete measured.skills.crlf;
  assert.deepEqual(measured.skills, {
    "a-skill": { description: "Folded text", tokens: Math.ceil((manifest.length + 400) / 4) },
    damaged: { description: "Folded text", tokens: null },
  }, "every Markdown file; one that cannot be read leaves the size unknown but not the description");
  assert.deepEqual(measured.harnesses.map((row) => [row.harness, row.rules == null]), [["opencode", true], ["claude", false], ["codex", true]], "a person's own file does not mean the harness was set up");
}

async function testRecording() {
  const before = installed({ rules: section("Core", 3000), skills: { "code-style": ["d", 2600] } });
  const after = installed({ rules: section("Core", 2000), skills: { "code-style": ["d", 1900] } });
  const stateFile = path.join(process.env.ROBOREPO_STATE_ROOT, "telemetry", "state.json");
  assert.deepEqual(await recordUpdateMarkers(before, after), [], "tracking was never turned on");
  fs.mkdirSync(path.dirname(stateFile), { recursive: true });
  fs.writeFileSync(stateFile, JSON.stringify({ enabled: false }));
  assert.deepEqual(await recordUpdateMarkers(before, after), [], "or is off");
  assert.deepEqual(listMarkers(), []);

  fs.writeFileSync(stateFile, JSON.stringify({ enabled: true }));
  assert.deepEqual(await recordUpdateMarkers(before, before), []);
  const lines = await recordUpdateMarkers(before, after);
  const markers = listMarkers();
  assert.equal(markers.length, 2);
  assert.deepEqual(markers.map((marker) => marker.session_skill ?? null), [null, "code-style"]);
  markers.forEach((marker, index) => {
    assert.ok(lines[index].includes(marker.marker_id) && lines[index].includes(marker.title));
    assert.deepEqual([marker.type, marker.scope, marker.repository_id, marker.metric, marker.tags], ["change", "all", null, null, ["roborepo-update"]]);
    assert.deepEqual(marker.watching_kinds, ["spike", "loop", "read-warning"]);
  });

  const events = path.join(process.env.ROBOREPO_STATE_ROOT, "telemetry", "events");
  fs.rmSync(events, { recursive: true });
  fs.writeFileSync(events, "in the way");
  const failed = await recordUpdateMarkers(before, after);
  assert.equal(failed.length, 1);
  assert.match(failed[0], /^warn: could not mark this update's large changes for telemetry: /);
  fs.rmSync(events);

  // A blank skill name is one the marker schema refuses, after the first marker was written.
  const partly = (count, size) => installed({ rules: section("Core", count), skills: { " ": ["d", size] } });
  const [kept, warning] = await recordUpdateMarkers(partly(3000, 2600), partly(2000, 1900));
  assert.ok(kept.includes(listMarkers().at(-1).marker_id), "the id of a marker that was recorded is still printed");
  assert.match(warning, /^warn: /);
}

// The commit is the application folder's, whatever folder the command runs in.
async function testCommit() {
  const checkout = path.join(tmp, "checkout");
  const installedInside = path.join(checkout, "node_modules", "roborepo");
  fs.mkdirSync(installedInside, { recursive: true });
  // Fixture commits run without the agent hooks an agent shell carries in these variables.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_CONFIG_")));
  const git = (...args) => {
    const result = spawnSync("git", ["-C", checkout, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8", env });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "first");
  assert.equal(isGitRoot(checkout), true);

  const record = async (appRoot) => {
    await recordUpdateMarkers(installed({ skills: { a: ["d", 2600] } }), installed({ skills: { a: ["d", 1900] } }), { appRoot });
    return listMarkers().at(-1);
  };
  const started = process.cwd();
  process.chdir(tmp);
  try {
    const fromCheckout = await record(checkout);
    assert.equal(fromCheckout.sha, git("rev-parse", "--short", "HEAD"));
    assert.deepEqual(fromCheckout.skills, ["a"]);
    assert.doesNotMatch(fromCheckout.description, /Installed version/);
    const fromPackage = await record(installedInside);
    assert.deepEqual([fromPackage.repo, fromPackage.branch, fromPackage.sha], [null, null, null], "a package inside some other repo does not take its commit");
    assert.match(fromPackage.description, /Installed version \d+\.\d+\.\d+/);
  } finally {
    process.chdir(started);
  }
}

// Any other type would retire the change and leave nothing in its place to judge.
function testOnlyAChangeSupersedes() {
  const change = createMarker({ type: "change", title: "kept", scope: "all" }, { cwd: null });
  for (const type of ["outcome", "note", "phase"]) {
    assert.throws(() => createMarker({ type, title: "t", scope: "all", supersedes: change.marker_id }, { cwd: null }), /only a change marker can supersede/);
  }
  assert.ok(!listMarkers().some((marker) => marker.supersedes === change.marker_id));
}

function testSupersedingKeepsTheTime() {
  assert.equal(isGitRoot(tmp), false);
  const first = createMarker({ type: "change", title: "first", scope: "all" }, { cwd: null });
  assert.deepEqual([first.repo, first.branch, first.sha], [null, null, null]);
  while (new Date().toISOString() === first.ts);
  const second = createMarker({ type: "change", title: "second", scope: "all", supersedes: first.marker_id }, { cwd: null });
  assert.equal(second.effective_at, first.effective_at);
  assert.ok(second.ts > first.ts, "its own time still says when it was recorded");
  const third = createMarker({ type: "change", title: "third", scope: "all", supersedes: second.marker_id }, { cwd: null });
  assert.equal(third.effective_at, first.effective_at, "through a chain of corrections");

  // Markers from before the field existed are dated by `ts`.
  const old = { schema: 1, marker_id: "mark_0123456789abcdef", type: "change", title: "old", ts: "2026-01-01T00:00:00.000Z" };
  fs.appendFileSync(path.join(process.env.ROBOREPO_STATE_ROOT, "telemetry", "events", "markers.jsonl"), `${JSON.stringify(old)}\n`);
  assert.equal(createMarker({ type: "change", title: "new", scope: "all", supersedes: old.marker_id }, { cwd: null }).effective_at, old.ts);
}
