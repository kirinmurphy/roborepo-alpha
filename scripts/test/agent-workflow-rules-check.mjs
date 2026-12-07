#!/usr/bin/env node
// Rule text that plan-suite skills depend on. Generated-output checks only prove the renders are
// current, so this pins the clauses themselves:
//
// - The shared delivery rule renders for every rules-capable harness, keeps its stop conditions,
//   and delivers from a new worktree rather than a branch in the primary checkout, or from the
//   session's own feature worktree when it already has one.
// - The plan suite's Plan or No Plan section renders only where that package is enabled.
// - The always-on branch-safety fragment states the workflow worktree exception.
// - The Claude rule enters a linked worktree with `EnterWorktree`, not `change_directory`, and knows
//   a hook trusts entry into the repo's worktree folder.
// - The Codex rule says guarded `roborepo delivery` commands, worktree creation included, are allowed.
// - The Temporary Files rule, which plan edits rely on for their working copy, renders for every
//   rules-capable harness and names the `roborepo scratch` folder.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { harnessIdsWithCapability, renderRulesPreview, renderSharedRulesPreview } from "../cli/rules-render.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (relative) => fs.readFileSync(path.join(repoRoot, relative), "utf8");
const normalize = (text) => text.replace(/\s+/g, " ").trim();

// ---- Delivery rule ----
const shared = normalize(renderSharedRulesPreview());
for (const clause of [
  "## Deliver Finished Work",
  "Skip this workflow for unfinished experiments, when the user asks to keep work local, or when the repository has no remote.",
  "Follow the active skill's delivery rules when it defines its own.",
  "Do it before the first edit: run `roborepo delivery worktree <branch> [<remote>]`, then move the session into the worktree it prints.",
  "starts the branch from the remote default branch with no upstream, which keeps unpublished local commits out of the pull request.",
  "never run `git worktree add` by hand for this.",
  "Entering a worktree of this repo in that folder needs no permission prompt in Claude and Codex.",
  "Other harnesses still ask for every worktree, as before.",
  "Stage only the paths or hunks from the requested work.",
  "Report the CI result and leave the merge to the user.",
]) {
  assert.ok(shared.includes(clause), `shared rules keep the delivery clause: "${clause}"`);
}
// Work is delivered from a new worktree, or the session's own feature worktree; the primary checkout
// never gets a new or different branch, and work the user asks for there is committed locally and pushed by the user.
const worktreeClauses = [
  "Create a new worktree for the work; never check out a new or different branch in the primary checkout.",
  "When the user explicitly asks for the work in the primary checkout, edit and commit there on the branch it has checked out, and leave the push to the user.",
  "A session that already runs in a linked worktree on a feature branch holding no other work, such as one the app made for the session, delivers from that worktree: create no second worktree or branch.",
  "Check before the first edit: run `roborepo delivery fetch <remote>`, then confirm the branch name is unused on the remote, the branch has no commits ahead of `<remote>/<default branch>`, and the worktree has no edits you did not make. If any of these fails, create a new worktree as above instead.",
];
const deliveryRule = (rendered) => rendered.match(/## Deliver Finished Work[^]*?(?=\n## |$)/)?.[0] ?? "";
for (const harness of harnessIdsWithCapability("rules")) {
  const delivery = deliveryRule(renderRulesPreview(harness, []));
  assert.ok(delivery, `${harness} renders the delivery rule`);
  for (const clause of worktreeClauses) {
    assert.ok(normalize(delivery).includes(clause), `${harness} delivery rule states: "${clause}"`);
  }
  for (const command of ["git switch -c", "git checkout -b"]) {
    assert.ok(!delivery.includes(command), `${harness} delivery rule never mentions \`${command}\``);
  }
}

// ---- Plan or No Plan, from the plan suite package ----
for (const harness of harnessIdsWithCapability("rules")) {
  const withSuite = normalize(renderRulesPreview(harness, ["plan-suite"]));
  assert.ok(withSuite.includes("## Plan or No Plan"), `${harness} renders Plan or No Plan with the plan suite enabled`);
  for (const clause of ["**Decisions.**", "**Reach.**", "**Independence.**", "Proceed on the Deliver Finished Work path without waiting", "Ask the user before the first edit", "Stop and offer `/plan-write`"]) {
    assert.ok(withSuite.includes(clause), `${harness} Plan or No Plan states: "${clause}"`);
  }
  assert.ok(!renderRulesPreview(harness, []).includes("## Plan or No Plan"), `${harness} omits Plan or No Plan without the plan suite`);
}

// ---- Worktree exception in the branch-safety fragment ----
const exception = (text, source) => {
  const match = normalize(text).match(/Invoking a workflow that explicitly creates its own worktree[^]*?checkout changes\./);
  assert.ok(match, `${source} states the workflow worktree exception`);
  return match[0];
};
const fragmentException = exception(read("globals/system/rules/shared/06-branch-safety.md"), "the shared branch-safety fragment");
assert.ok(fragmentException.includes("such as `/plan-execute`"), "the exception names the plan-execute workflow");

// ---- Claude worktree entry ----
const claude = normalize(renderRulesPreview("claude", []));
assert.ok(claude.includes("enter a linked worktree of this repo with `EnterWorktree({ path })`"), "Claude enters worktrees with EnterWorktree");
assert.ok(!/entering a worktree means calling `change_directory`/.test(claude), "Claude no longer directs agents to change_directory");
assert.ok(claude.includes("A hook trusts `EnterWorktree({ path })` into a worktree of this repo in its worktree folder"), "Claude knows worktree entry is trusted");

// ---- Codex runs guarded delivery commands outside its sandbox ----
const codexRules = normalize(renderRulesPreview("codex", []));
assert.ok(codexRules.includes("`roborepo delivery` commands, `roborepo delivery worktree` included, match an allow rule"), "Codex knows delivery commands are allowed");

// ---- Temporary Files rule ----
for (const harness of harnessIdsWithCapability("rules")) {
  const rendered = normalize(renderRulesPreview(harness, []));
  assert.ok(rendered.includes("## Temporary Files"), `${harness} renders the Temporary Files rule`);
  assert.ok(rendered.includes("The folder `roborepo scratch <name>` prints"), `${harness} names the roborepo scratch folder`);
}

console.log("agent-workflow-rules-check passed");
