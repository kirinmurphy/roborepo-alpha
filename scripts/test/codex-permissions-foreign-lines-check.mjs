#!/usr/bin/env node
// renderCodexConfig regenerates the managed permissions block in ~/.codex/config.toml. The block
// sits where TOML top-level keys end, so another tool can add a setting inside it — Codex did this
// with the user's `notify` hook, and replacing the block wholesale deleted it. Lines the block did
// not generate must survive every render: top-level ones move above the block, tables below it.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { renderCodexConfig, resolveArbitraryCommands, resolveBehaviors } from "../harnesses/permissions-render.mjs";
import { mergeCodexConfig } from "../cli/root-config-merge.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, "manifests", "inventory", "agent-permissions.json"), "utf8"));
const behaviors = resolveBehaviors(manifest);
const commands = resolveArbitraryCommands(manifest);
const render = (text) => renderCodexConfig(text, behaviors, commands, "config.toml", { workspaceRoots: ["/work/root"] });

const between = (text) => text.slice(text.indexOf("# BEGIN GENERATED AGENT PERMISSIONS"), text.indexOf("# END GENERATED AGENT PERMISSIONS"));
const before = (text) => text.slice(0, text.indexOf("# BEGIN GENERATED AGENT PERMISSIONS"));
const after = (text) => text.slice(text.indexOf("# END GENERATED AGENT PERMISSIONS"));

// The layout found in a real config: Codex put `notify` after roborepo's top-level keys, inside the
// block, ahead of the block's first table.
const realLayout = `model = "gpt-6-sol"
model_reasoning_effort = "high"
# BEGIN GENERATED AGENT PERMISSIONS
# Source: manifests/inventory/agent-permissions.json
approval_policy = "on-request"
default_permissions = "managed-workspace"

notify = ["/Applications/Example.app/Contents/MacOS/client", "turn-ended"]

[permissions.managed-workspace]
extends = ":workspace"

[permissions.managed-workspace.network]
enabled = false
# END GENERATED AGENT PERMISSIONS

[tui]
status_line = ["model-with-reasoning"]
`;

const rendered = render(realLayout);
assert.match(before(rendered), /^notify = \["\/Applications\/Example\.app\/Contents\/MacOS\/client", "turn-ended"\]$/m,
  "a foreign top-level key inside the block moves above it");
assert.doesNotMatch(between(rendered), /notify/, "the regenerated block holds only roborepo's lines");
assert.equal((rendered.match(/^notify =/gm) || []).length, 1, "the foreign key is kept exactly once");
assert.equal((rendered.match(/^approval_policy =/gm) || []).length, 1, "roborepo's own keys are regenerated, not duplicated");
assert.match(after(rendered), /\[tui\]\nstatus_line/, "content after the block is untouched");
assert.equal(render(rendered), rendered, "rendering again changes nothing");

// A multi-line foreign value moves whole; a foreign table inside the block moves below it; a
// comment above a foreign key travels with it.
const mixed = `model = "x"
# BEGIN GENERATED AGENT PERMISSIONS
approval_policy = "never"
# keep me
hooks_dirs = [
  "/a",
  "/b # not a comment",
]
default_permissions = ":read-only"

[notice.model_migrations]
"old" = "new"

[permissions.managed-workspace]
extends = ":workspace"
# END GENERATED AGENT PERMISSIONS
`;
const mixedOut = render(mixed);
assert.match(before(mixedOut), /# keep me\nhooks_dirs = \[\n  "\/a",\n  "\/b # not a comment",\n\]\n/,
  "a multi-line array and its comment move above the block intact");
assert.match(after(mixedOut), /\[notice\.model_migrations\]\n"old" = "new"/, "a foreign table moves below the block");
assert.doesNotMatch(between(mixedOut), /notice|hooks_dirs|keep me/, "nothing foreign is left inside the block");
assert.equal(render(mixedOut), mixedOut, "the mixed case is stable on a second render");

// A block with nothing foreign renders exactly as before this change.
const clean = render(`model = "x"\n${between(rendered)}# END GENERATED AGENT PERMISSIONS\n`);
assert.equal(before(clean), 'model = "x"\n', "a clean block gains nothing above it");

for (const bucket of ["allow", "deny"]) {
  const renderProfile = (text) => renderCodexConfig(text, resolveBehaviors(manifest, { "write-files": bucket }), commands, "config.toml");
  const output = renderProfile(mixed);
  assert.match(output, /"~\/\.ssh\/\*\*" = "deny"/);
  assert.match(after(output), /\[notice\.model_migrations\]/);
  assert.match(before(renderProfile(realLayout)), /^notify =/m);
  assert.equal(renderProfile(output), output);
}
// `roborepo update` merges the repo's template into the live file, then renders the block. The
// template carries no workspace roots, because they come from the repo the update runs in. The merge
// must not carry the live block's roots table out of the block as a setting of the user's own, or the
// render adds a second copy and Codex refuses the duplicate table.
const template = fs.readFileSync(path.join(repoRoot, "generated", "codex", "config.toml"), "utf8");
assert.doesNotMatch(template, /workspace_roots/, "the template has no roots, as in a real update");
const firstUpdate = render(template);
let live = `${firstUpdate}\n[tui]\nstatus_line = ["model-with-reasoning"]\n`;
for (let update = 2; update <= 3; update += 1) {
  live = render(mergeCodexConfig(template, live));
  assert.equal((live.match(/^\[permissions\.managed-workspace\.workspace_roots\]$/gm) || []).length, 1, `update ${update} keeps one roots table`);
  assert.doesNotMatch(after(live), /\[permissions\./, `update ${update} leaves no block-owned table below the block`);
  assert.match(after(live), /\[tui\]\nstatus_line/, `update ${update} keeps the user's own table`);
}
// The block states `user` as the approvals reviewer unless the user's config sets one, wherever that line
// is: above the block, or inside it, where Codex or the merge can put it. Codex refuses a repeated key.
const reviewers = (text) => text.match(/^approvals_reviewer.*$/gm);
const SET = { user: 'approvals_reviewer = "user"', auto: 'approvals_reviewer = "auto_review"' };
const none = firstUpdate.replace(/^approvals_reviewer.*\n/m, "");
const inBlock = (line) => none.replace(/^approval_policy.*\n/m, `$&${line}\n`);
for (const [name, config, expected, where] of [
  ["none set", none, SET.user, between],
  ["RoboRepo's own line", firstUpdate, SET.user, between],
  ["auto_review above the block", `${SET.auto}\n${none}`, SET.auto, before],
  ["auto_review above RoboRepo's own line", `${SET.auto}\n${firstUpdate}`, SET.auto, before],
  ["auto_review inside the block", inBlock(SET.auto), SET.auto, before],
  ["auto_review with a comment, inside the block", inBlock(`${SET.auto} # mine`), `${SET.auto} # mine`, before],
  ["the user's own user line above RoboRepo's", `${SET.user}\n${firstUpdate}`, SET.user, (text) => text],
  ["the user's own user line, before RoboRepo stated one", `${SET.user}\n${none}`, SET.user, (text) => text],
  ["auto_review with no block yet", `${SET.auto}\nmodel_reasoning_effort = "high"\n`, SET.auto, before],
]) {
  for (const [route, update] of [["render", render], ["merge then render", (text) => render(mergeCodexConfig(template, text))]]) {
    let text = config;
    for (let round = 1; round <= 2; round += 1) {
      text = update(text);
      assert.deepEqual(reviewers(text), [expected], `${name}: one reviewer line after ${route} ${round}`);
      assert.deepEqual(reviewers(where(text)), [expected], `${name}: in its place after ${route} ${round}`);
    }
    assert.equal(update(text), text, `${name}: ${route} again changes nothing`);
  }
}
// Directly below the block, a line belongs to the block's last table and sets nothing.
for (const line of Object.values(SET)) {
  const below = none.replace(/^# END GENERATED AGENT PERMISSIONS$/m, `$&\n${line}`);
  for (const text of [render(below), render(mergeCodexConfig(template, below))]) assert.deepEqual(reviewers(between(text)), [SET.user], `${line} below the block: the person still approves`);
}
// What the user wrote above their own reviewer stays above it: a comment, and a setting whose key has
// quoted parts.
for (const held of ["# why the AI reviews", 'projects."/x".trust_level = "trusted"']) {
  for (const config of [`${held}\n${SET.auto}\n${none}`, `${held}\n${SET.auto}\n${firstUpdate}`, `${held}\n${SET.auto}\nmodel_reasoning_effort = "high"\n`]) {
    const once = render(mergeCodexConfig(template, config));
    assert.ok(before(once).includes(`${held}\n${SET.auto}\n`), `an update keeps ${held}`);
    assert.equal(once.split(held).length, 2, "once");
    assert.equal(render(mergeCodexConfig(template, once)), once);
  }
  // Their own `user` line becomes RoboRepo's, and what was above it stays through later updates.
  let text = `model = "m"\nmodel_reasoning_effort = "high"\n${held}\n${SET.user}\n`;
  for (let update = 1; update <= 3; update += 1) {
    text = render(mergeCodexConfig(template, text));
    assert.equal(before(text).split(held).length, 2, `update ${update} keeps ${held} once`);
  }
}
const quoted = `developer_instructions = """\n[Rules]\napprovals_reviewer = "x"\n"""\n`;
assert.equal(render(`${quoted}${SET.auto}\n${none}`).split(SET.user).length, 1, "a line like a table inside a string does not hide the user's reviewer");
assert.match(between(render(`${quoted}${none}`)), /^approvals_reviewer = "user"$/m, "a line inside a string is not a setting");
// An escaped delimiter does not end the string.
const escaped = `developer_instructions = """\nUse \\""" for a delimiter.\n[Rules]\n"""\n`;
assert.deepEqual(reviewers(render(`${escaped}${SET.auto}\nmodel_reasoning_effort = "high"\n`)), [SET.auto], "a string with an escaped delimiter does not hide the user's reviewer");
for (const text of [quoted, escaped]) {
  for (const [config, expected] of [[`${text}${SET.auto}\n${none}`, SET.auto], [`${text}${none}`, SET.user]]) {
    const once = render(mergeCodexConfig(template, config));
    assert.ok(once.includes(text), "an update keeps a multi-line string whole");
    assert.deepEqual(reviewers(once.replace(text, "")), [expected]);
    assert.equal(render(mergeCodexConfig(template, once)), once);
  }
}
// Text the user wrote inside a string is theirs, also when it reads like RoboRepo's own line.
const instructions = `developer_instructions = """\n${SET.user}\n\n[Rules]\nask first\n"""`;
const withInstructions = render(inBlock(instructions));
assert.ok(withInstructions.includes(instructions), "a string inside the block is kept whole");
assert.equal(render(withInstructions), withInstructions);
const profile = render(`${none}\n[profiles.fast]\n${SET.auto}\n`);
assert.deepEqual(reviewers(profile), [SET.user, SET.auto], "a profile's own reviewer does not stand in for the top-level one");

// Earlier renders granted each managed repo's Git folders and marked protected branch refs read-only.
// The profile no longer grants either, so an update drops those lines and keeps the user's own.
const withGrants = `model = "x"
# BEGIN GENERATED AGENT PERMISSIONS
approval_policy = "on-request"
default_permissions = "managed-workspace"

[permissions.managed-workspace]
extends = ":workspace"

[permissions.managed-workspace.filesystem]
"/Users/you/app/.git/refs/**" = "write"
"/Users/you/app/.git/objects/**" = "write"
"/Users/you/app/.git/worktrees/**" = "write"
"/Users/you/app/.git/refs/heads/main" = "read"
"/Users/you/.worktrees/app/**" = "write"

[permissions.managed-workspace.network]
enabled = false

[projects."/Users/you/app"]
trust_level = "trusted"
# END GENERATED AGENT PERMISSIONS
`;
const updated = render(withGrants);
assert.doesNotMatch(updated, /\.git\/|\.worktrees\/app/, "an update removes the old Git folder and worktree grants");
assert.doesNotMatch(between(updated), /= "read"/, "the block marks nothing read-only");
assert.match(after(updated), /\[projects\."\/Users\/you\/app"\]\ntrust_level = "trusted"/, "the user's own table inside the old block is kept below it");
assert.equal(render(updated), updated, "rendering the updated config again changes nothing");

console.log("codex-permissions-foreign-lines ok");
