#!/usr/bin/env node
// Rule text that plan-suite skills depend on. Generated-output checks only prove the renders are
// current, so this pins the clauses themselves:
//
// - The shared delivery rule renders for every rules-capable harness, keeps its stop conditions,
//   and delivers from a new worktree rather than a branch in the primary checkout, or from the
//   session's own feature worktree when it already has one.
// - Every harness is told to wait for CI, what to do with each result, and that Auto-fix does not
//   replace the wait; only a harness that declares `background-wake` is told to wait in the background,
//   with a shell time limit that outlasts the command's own `--timeout`.
// - The plan suite's Plan or No Plan section renders only where that package is enabled.
// - The always-on branch-safety fragment stays short and states the workflow worktree exception.
// - The Claude rule enters a linked worktree with `EnterWorktree`, not `change_directory`, and knows
//   a hook trusts entry into the repo's worktree folder.
// - The Codex rule says guarded `roborepo delivery` commands, worktree creation included, are allowed.
// - The Temporary Files rule, which plan edits rely on for their working copy, renders for every
//   rules-capable harness and names the `roborepo scratch` folder.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { harnessIdsWithCapability, harnessRuleDirs, renderHarnessRulesPreview, renderRulesPreview, renderSharedRulesPreview, ruleDirsFor } from "../cli/rules-render.mjs";
import { listHarnessProviders } from "../harnesses/registry.mjs";
import { DEFAULT_TIMEOUT_MS } from "../../modules/delivery/ci-status.mjs";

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

// ---- Following CI ----
const CI_CLAUSES = [
  "After each push to a pull request, run `roborepo delivery ci --wait`.",
  "Auto-fix reports failures and comments but never a pass, and one waiting command is not polling.",
  "Wait in the turn, unless a later rule says this harness wakes the session when a background command ends.",
  "Never end the turn with CI unread unless a background wait is running.",
  "| `passed` | Resume the steps that were waiting",
  "| `failed` | Fix, commit, push, and wait again. Stop and report after 3 fix commits for the same check |",
  "| `base-failure` | The base branch fails too. Report it and continue; never call it green |",
  "| `conflicting` | Merge the base branch in, resolve, push, and wait again.",
  "Fixing a pull request's own feature branch includes merging its base branch in, without asking",
  "Merging the feature branch into the base stays the user's.",
  "load `pr-followup` once per task, when the session lists it",
];
for (const harness of harnessIdsWithCapability("rules")) {
  const rendered = normalize(renderRulesPreview(harness, []));
  for (const clause of CI_CLAUSES) assert.ok(rendered.includes(clause), `${harness} rules state: "${clause}"`);
  assert.ok(rendered.includes("Merging the base branch into a pull request's own feature branch needs no approval (Follow CI)"), `${harness}: branch safety names the base-merge exception`);
}

// The background wait reaches a harness exactly when its provider declares that it wakes, whether the
// provider exists today or is added later.
const WAKE_DIR = "globals/system/rules/capabilities/background-wake";
const BACKGROUND_WAIT = "Instead of waiting in the turn (Follow CI), start `roborepo delivery ci --wait` with the shell tool's background option";
for (const provider of listHarnessProviders()) {
  const wakes = provider.manifest.capabilities.includes("background-wake");
  assert.equal(normalize(renderRulesPreview(provider.id, [])).includes(BACKGROUND_WAIT), wakes, `${provider.id} ${wakes ? "gets" : "does not get"} the background-wait rule`);
  assert.equal(renderHarnessRulesPreview(provider.manifest).sources.includes(WAKE_DIR), wakes, `${provider.id}'s rules preview names its sources`);
}
// Two limits apply to a background wait: the shell tool's `timeout` and the command's `--timeout`. The
// rule names each, and the command's must end first, or the wait is killed before it reports a state.
const wakeRule = normalize(read(`${WAKE_DIR}/50-wait-in-background.md`));
const shellTimeoutMs = Number(wakeRule.match(/the shell tool's own `timeout` set to `(\d+)`/)?.[1]);
const SHELL_TIMEOUT_MAX_MS = 2 * 60 * 60_000;
const commandMinutes = DEFAULT_TIMEOUT_MS / 60_000;
assert.ok(shellTimeoutMs > DEFAULT_TIMEOUT_MS && shellTimeoutMs <= SHELL_TIMEOUT_MAX_MS, "the background wait's shell timeout outlasts the command's default and stays within the shell tool's maximum");
assert.ok(wakeRule.includes(`Leave the command's \`--timeout\` at its ${commandMinutes}-minute default`), "the background-wait rule states the command's real default");
assert.ok(wakeRule.includes(`With less than ${commandMinutes} minutes of those 3 hours left, pass the seconds left as \`--timeout\``), "a repeated background wait ends at the 3-hour stop");
for (const [capabilities, expected] of [
  [["rules", "background-wake"], [WAKE_DIR, "globals/system/rules/newcomer"]],
  [["rules"], ["globals/system/rules/newcomer"]],
]) {
  const manifest = { id: "newcomer", capabilities };
  assert.deepEqual(harnessRuleDirs(manifest), expected, `a new harness with ${capabilities.join(" and ")}`);
  assert.equal(normalize(renderHarnessRulesPreview(manifest).text).includes(BACKGROUND_WAIT), expected.length === 2);
}
for (const line of read("manifests/platform/rule-targets.tsv").split("\n").filter((row) => row && !row.startsWith("#"))) {
  const [target, dirs] = line.split("\t");
  const provider = listHarnessProviders().find(({ id }) => target.startsWith(`generated/${id}/`));
  assert.deepEqual(dirs.split(","), ruleDirsFor(provider.id), `${target} is rendered from the folders ${provider.id} reads`);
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

// ---- The branch-safety fragment: short, with what no hook enforces ----
const branchSafety = normalize(read("globals/system/rules/shared/06-branch-safety.md"));
for (const clause of [
  "Ask before moving a checkout",
  "Ask before creating a branch or worktree too, unless Deliver Finished Work or a workflow the user invoked that creates its own worktree, such as `/plan-execute`, calls for it.",
  "move the session into it before the first edit",
  "never revert or stash them",
  // The hook that refuses these moves cannot see one made inside a script or alias.
  "Never move a checkout that has `main` or another protected branch checked out, and never check out a new branch in the primary checkout, even with approval or from a script.",
]) {
  assert.ok(branchSafety.includes(clause), `the shared branch-safety fragment states: "${clause}"`);
}
assert.ok(branchSafety.split(" ").length <= 140, "the branch-safety fragment stays a few lines");

// ---- Claude worktree entry ----
const claude = normalize(renderRulesPreview("claude", []));
assert.ok(claude.includes("enter a linked worktree of this repo with `EnterWorktree({ path })`"), "Claude enters worktrees with EnterWorktree");
assert.ok(!/entering a worktree means calling `change_directory`/.test(claude), "Claude no longer directs agents to change_directory");
assert.ok(claude.includes("A hook trusts `EnterWorktree({ path })` into a worktree of this repo in its worktree folder"), "Claude knows worktree entry is trusted");

// ---- Codex escalates guarded commands, which RoboRepo's hook approves ----
const codexRules = normalize(renderRulesPreview("codex", []));
assert.ok(codexRules.includes("Request it with `require_escalated` on the plain command, in the repo the session is in"), "Codex escalates guarded commands");
assert.ok(codexRules.includes("follow its `Next:` line"), "Codex follows the blocked message");
assert.ok(codexRules.includes("Commit with `roborepo delivery commit --message-file <file> -- <paths>`"), "Codex commits through the guarded command");
assert.ok(codexRules.includes("tell the user to open the folder it prints as a new session"), "Codex works in the worktree from its own session");
assert.ok(!codexRules.includes("match an allow rule and run without a prompt, inside the sandbox"), "the retired allow-rule guidance is gone");
assert.ok(!codexRules.includes("tell the user to run `roborepo update` from this repo"), "no update is needed per repo");

// ---- Temporary Files rule ----
for (const harness of harnessIdsWithCapability("rules")) {
  const rendered = normalize(renderRulesPreview(harness, []));
  assert.ok(rendered.includes("## Temporary Files"), `${harness} renders the Temporary Files rule`);
  assert.ok(rendered.includes("The folder `roborepo scratch <name>` prints"), `${harness} names the roborepo scratch folder`);
}

console.log("agent-workflow-rules-check passed");
