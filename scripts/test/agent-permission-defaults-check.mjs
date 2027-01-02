#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { claudePermissions, renderCodexRules } from "../harnesses/permissions-render.mjs";
import { ROBOREPO_UNSANDBOXED_SUBCOMMANDS } from "../harnesses/claude/sandbox-settings.mjs";
import { setCommandBucket } from "../cli/config-mutate.mjs";
import { POLICY_GUARDED_COMMANDS } from "../cli/hook-snapshot.mjs";
import { opencodePermissionLists } from "../harnesses/opencode/permissions.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

// Assert shipped defaults in clean projections, independent of local provider overrides.
const defaults = JSON.parse(fs.readFileSync(path.join(repoRoot, "manifests/inventory/agent-permissions.json"), "utf8"));
const claude = claudePermissions(defaults);
const codex = renderCodexRules(defaults);
const guarded = defaults.behaviors.filter((behavior) => ["guarded-delivery", "plan-lifecycle"].includes(behavior.id));
assert.equal(guarded.length, 2);
// Codex renders no rule for them: an allow rule would make it ignore the escalation request that
// RoboRepo's approval hook answers.
for (const behavior of guarded) {
  assert.equal(behavior.bucket, "allow");
  for (const tokens of behavior.commands) {
    assert.ok(claude.allow.includes(`Bash(${tokens.join(" ")}:*)`));
    assert.ok(!codex.includes(`pattern=${JSON.stringify(tokens).replaceAll(",", ", ")},`), `Codex renders no rule for ${tokens.join(" ")}`);
  }
}
for (const command of ["gh pr edit", "gh pr ready"]) {
  assert.ok(claude.ask.includes(`Bash(${command}:*)`));
}
for (const command of ["gh pr merge", "gh api", "git push --force"]) {
  assert.ok(claude.deny.includes(`Bash(${command}:*)`));
}
for (const command of ["git fetch", "gh run rerun", "git worktree add", "git merge"]) {
  assert.ok(!claude.allow.includes(`Bash(${command}:*)`));
}
const planStore = defaults.behaviors.find((behavior) => behavior.id === "plan-store-commands");
assert.equal(planStore?.bucket, "allow");
for (const subcommand of ["archive", "close"]) {
  const tokens = ["roborepo", "plans", subcommand];
  assert.ok(planStore.commands.some((command) => command.join(" ") === tokens.join(" ")));
  assert.ok(claude.allow.includes(`Bash(${tokens.join(" ")}:*)`));
}
assert.ok(!claude.allow.includes("Bash(roborepo delivery:*)"));
assert.ok(!claude.allow.includes("Bash(roborepo plans:*)"));

// A roborepo command that runs outside the shell sandbox is allowed without a prompt only when
// someone reviewed it: it belongs to a guarded behavior, whose commands each validate their own
// target, or it is a read-only command listed here by name. Command definitions carry no read-only
// flag, so the sandbox exclusion list stands in for "runs outside the sandbox". An allow rule and
// an excluded entry overlap when either is a prefix of the other: `roborepo git` over
// `git worktrees` let `git worktrees discard` run unprompted, and `plans` covers `plans sync-base`.
const GUARDED_BEHAVIORS = new Set(["plan-store-commands", "plan-lifecycle", "guarded-delivery", "check-github-identity", "save-case-study"]);
// The skill, config, workspace, package dev, and dev checks print a report and write nothing; each
// writing form either has another verb or lacks the `--check` that follows the verb directly.
const REVIEWED_READ_ONLY = new Set([
  "git worktrees archives", "git worktrees discard-preview",
  "skill audit --check", "skill triggers --check", "skill render-commands --check", "skill inspect",
  "config status", "config rules --check", "config rules check-home", "config root inspect",
  "workspace status", "workspace validate", "package dev validate", "dev status", "dev fixture status",
]);
const isPrefix = (short, long) => short.length <= long.length && short.every((token, i) => long[i] === token);
const excluded = ROBOREPO_UNSANDBOXED_SUBCOMMANDS.map((entry) => entry.split(" "));
// A behavior whose allow the push guard hook gates (`allowGuardedByHook`) is reviewed when every
// command it allows is one the hook guards.
const hookGuards = (tokens) => POLICY_GUARDED_COMMANDS.some((command) => command.join(" ") === ["roborepo", ...tokens].join(" "));
const unreviewed = [];
for (const behavior of defaults.behaviors) {
  if (behavior.kind !== "commands" || behavior.bucket !== "allow" || GUARDED_BEHAVIORS.has(behavior.id)) continue;
  if (behavior.allowGuardedByHook && behavior.commands.every(([cli, ...tokens]) => cli === "roborepo" && hookGuards(tokens))) continue;
  for (const [cli, ...tokens] of behavior.commands) {
    if (cli !== "roborepo" || REVIEWED_READ_ONLY.has(tokens.join(" "))) continue;
    assert.ok(claude.allow.includes(`Bash(roborepo ${tokens.join(" ")}:*)`), `${behavior.id} renders roborepo ${tokens.join(" ")}`);
    for (const entry of excluded) {
      if (isPrefix(tokens, entry) || isPrefix(entry, tokens)) {
        unreviewed.push(`${behavior.id}: "roborepo ${tokens.join(" ")}" overlaps the unsandboxed "roborepo ${entry.join(" ")}"`);
      }
    }
  }
}
assert.deepEqual(unreviewed, [], "an allowed roborepo command runs outside the sandbox without a review: narrow the rule to read-only commands, move it to a guarded behavior, or list it in REVIEWED_READ_ONLY");
for (const id of GUARDED_BEHAVIORS) {
  assert.equal(defaults.behaviors.find((behavior) => behavior.id === id)?.bucket, "allow", `${id} is a guarded allow behavior`);
}

// The commands that apply the permission policy (they reach recordAppRoot, which refreshes the hook
// snapshot) never run without a prompt unless the push guard hook gates them: with an agent edit
// to the manifest or a hook in the application folder, an ungated allow would apply it with nobody
// asked. This holds for every allowed behavior, the guarded ones above included.
// In `config` and `package dev`, only the writing verbs apply it: `config status`, `config rules`
// checks, `config root inspect`, and `package dev validate` only read.
const POLICY_APPLYING = ["update", "init", "web", "setup", "config apply", "config permissions", "presets apply", "package enable",
  "package disable", "package reconcile", "package adopt-live", "package manage", "package dev create", "package dev add-skill",
  "delivery post-merge"]
  .map((entry) => entry.split(" "));
const ungated = [];
for (const behavior of defaults.behaviors) {
  if (behavior.kind !== "commands" || behavior.bucket !== "allow") continue;
  for (const [cli, ...tokens] of behavior.commands) {
    if (cli !== "roborepo") continue;
    if (!POLICY_APPLYING.some((entry) => isPrefix(tokens, entry) || isPrefix(entry, tokens))) continue;
    if (!behavior.allowGuardedByHook || !hookGuards(tokens)) ungated.push(`${behavior.id}: roborepo ${tokens.join(" ")}`);
  }
}
assert.deepEqual(ungated, [], "an allowed command applies the permission policy without the push guard hook gating it");
const update = defaults.behaviors.find((behavior) => behavior.commands?.some((command) => command.join(" ") === "roborepo update"));
assert.equal(update?.bucket, "allow", "agents may run roborepo update without a prompt");
assert.equal(update?.allowGuardedByHook, true, "the push guard hook gates it");
assert.ok(claude.allow.includes("Bash(roborepo update:*)"), "Claude allows it; the hook asks while the policy differs");
assert.ok(codex.includes('pattern=["roborepo", "update"], decision="allow"'), "Codex allows it; the hook refuses while the policy differs");
// `delivery post-merge` runs the repo's own command list, which here includes `roborepo update`.
const postMerge = defaults.behaviors.find((behavior) => behavior.commands?.some((command) => command.join(" ") === "roborepo delivery post-merge"));
assert.equal(postMerge?.allowGuardedByHook, true, "the push guard hook gates roborepo delivery post-merge");
assert.ok(claude.allow.includes("Bash(roborepo delivery post-merge:*)"), "Claude allows it; the hook asks while the policy differs");
assert.ok(codex.includes('pattern=["roborepo", "delivery", "post-merge"], decision="allow"'), "Codex allows it; the hook refuses while the policy differs");
// Read-only roborepo checks run without a prompt: Claude's ask outranks its allow, so no ask rule may
// be a prefix of them. The writing verbs beside them still ask.
const askPrefixes = claude.ask.map((rule) => /^Bash\((.*):\*\)$/.exec(rule)?.[1]).filter(Boolean);
for (const command of ["roborepo skill audit --check", "roborepo skill triggers --check", "roborepo config status",
  "roborepo config rules --check", "roborepo workspace status", "roborepo package dev validate", "roborepo dev status",
  "roborepo dev fixture status", "roborepo git worktrees discard-preview", "roborepo dev delivery-check-preview"]) {
  assert.ok(claude.allow.includes(`Bash(${command}:*)`), `Claude allows ${command}`);
  const covering = askPrefixes.filter((prefix) => command === prefix || command.startsWith(`${prefix} `));
  assert.deepEqual(covering, [], `no ask rule covers ${command}`);
  assert.ok(codex.includes(`pattern=${JSON.stringify(command.split(" ")).replaceAll(",", ", ")}, decision="allow"`), `Codex allows ${command}`);
}
for (const command of ["roborepo config apply", "roborepo skill sync-global", "roborepo workspace use", "roborepo package dev create", "roborepo dev fixture start",
  "roborepo dev start", "roborepo dev stop", "roborepo dev delivery-check"]) {
  assert.ok(claude.ask.includes(`Bash(${command}:*)`), `Claude asks for ${command}`);
}
// It starts agent sessions and opens real pull requests, so every harness asks each time.
assert.ok(codex.includes('prefix_rule(pattern=["roborepo", "dev", "delivery-check"], decision="prompt")'), "Codex asks for the delivery check");
assert.equal(opencodeShellRules("roborepo dev delivery-check --deliver").at(-1)?.effect, "ask", "OpenCode, where the last matching rule decides, asks for the delivery check");
assert.ok(!ROBOREPO_UNSANDBOXED_SUBCOMMANDS.some((prefix) => "dev delivery-check".startsWith(prefix)), "the delivery check leaves Claude's sandbox only when approved");
{
  const covering = opencodeShellRules("roborepo dev delivery-check-preview --harness claude");
  assert.ok(covering.length > 0, "OpenCode has a rule for the preview");
  assert.deepEqual(covering.filter((rule) => rule.effect !== "allow").map((rule) => rule.resource), [], "OpenCode allows the preview");
}
// The discard preview deletes nothing, so no harness's ask on `discard` may reach it. Each harness
// matches whole words: Claude's `Bash(x:*)`, Codex's token patterns, and OpenCode's `x *` globs.
{
  const preview = ["roborepo", "git", "worktrees", "discard-preview", "feature", "--scope", "all"];
  const codexPrompts = [...codex.matchAll(/prefix_rule\(pattern=(\[[^\]]*\]), decision="(prompt|forbidden)"\)/g)].map((match) => JSON.parse(match[1]));
  assert.ok(codexPrompts.some((pattern) => pattern.join(" ") === "roborepo git worktrees discard"), "Codex prompts for discard");
  assert.deepEqual(codexPrompts.filter((pattern) => isPrefix(pattern, preview)), [], "no Codex prompt rule covers discard-preview");
  assert.ok(opencodeShellRules("roborepo git worktrees discard x").some((rule) => rule.resource === "roborepo git worktrees discard *" && rule.effect === "ask"), "OpenCode asks for discard");
  const covering = opencodeShellRules(preview.join(" "));
  assert.deepEqual(covering.filter((rule) => rule.effect !== "allow").map((rule) => rule.resource), [], "no OpenCode ask or deny covers discard-preview");
  assert.ok(covering.length > 0, "OpenCode allows discard-preview");
}
// OpenCode's shell rules that match a command, in order.
function opencodeShellRules(command) {
  const matches = (glob) => new RegExp(`^${glob.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`).test(command);
  return opencodePermissionLists(defaults).permissions.filter((rule) => rule.action === "shell" && matches(rule.resource));
}
// A writing form that shares a check's prefix is in no rule, so it prompts by default.
for (const command of ["roborepo skill audit", "roborepo skill render-commands", "roborepo config rules"]) {
  assert.ok(!claude.allow.includes(`Bash(${command}:*)`), `${command} without --check is not allowed`);
}
// Commands that erase data, remove a worktree, or let agents run a repository's hooks outside the
// sandbox prompt, on every harness, and no allow rule is a prefix of them.
for (const command of ["roborepo telemetry disable", "roborepo telemetry purge", "roborepo git worktrees discard", "roborepo git trust", "roborepo git untrust"]) {
  const tokens = command.split(" ");
  assert.ok(claude.ask.includes(`Bash(${command}:*)`), `Claude asks for ${command}`);
  assert.ok(codex.includes(`pattern=${JSON.stringify(tokens).replaceAll(",", ", ")}, decision="prompt"`), `Codex prompts for ${command}`);
  for (const rule of claude.allow) {
    const allowed = /^Bash\((.*):\*\)$/.exec(rule)?.[1].split(" ");
    assert.ok(!allowed || !isPrefix(allowed, tokens), `${rule} must not cover ${command}`);
  }
}
for (const command of ["roborepo telemetry", "roborepo git"]) {
  assert.ok(!claude.allow.includes(`Bash(${command}:*)`), `${command} is not allowed as a whole namespace`);
}
// Trusting a repository writes each harness home, which the sandbox refuses on purpose, so the two
// commands that change trust run outside it, behind their prompt.
for (const sub of ["git trust", "git untrust"]) {
  assert.ok(ROBOREPO_UNSANDBOXED_SUBCOMMANDS.includes(sub), `roborepo ${sub} runs outside the sandbox`);
}
assert.ok(codex.includes('pattern=["roborepo", "git", "trusted"], decision="allow"'), "Codex allows roborepo git trusted");
for (const command of ["roborepo git trusted", "roborepo telemetry status", "roborepo telemetry report", "roborepo git inventory", "roborepo plans validate", "roborepo plans repair", "roborepo plans sync-base"]) {
  assert.ok(claude.allow.includes(`Bash(${command}:*)`), `${command} stays allowed`);
}

// Saving a case study runs without a prompt; choosing the folder it is saved in asks.
for (const [command, bucket, decision] of [
  ["roborepo case-study where", "allow", "allow"],
  ["roborepo case-study save", "allow", "allow"],
  ["roborepo case-study config", "ask", "prompt"],
]) {
  assert.ok(claude[bucket].includes(`Bash(${command}:*)`), `Claude: ${command} is ${bucket}`);
  assert.ok(codex.includes(`pattern=${JSON.stringify(command.split(" ")).replaceAll(",", ", ")}, decision="${decision}"`), `Codex: ${command} is ${decision}`);
}
assert.ok(!claude.allow.includes("Bash(roborepo case-study:*)"), "the case-study namespace is not allowed as a whole");
assert.deepEqual(ROBOREPO_UNSANDBOXED_SUBCOMMANDS.filter((entry) => entry.startsWith("case-study")), ["case-study save", "case-study config"],
  "case-study where stays in the sandbox");

// A personal command rule is written into each harness's own rule format, so a token that would
// widen the rule (`*`) or end the string it is written into (a quote, a backslash, a control
// character) is refused before anything is read or written.
for (const tokens of [["*"], ["git", "*"], ["rm", "-rf*"], ["echo", 'a"b'], ["echo", "a'b"], ["echo", "a\\b"], ["echo", "a\nb"], ["echo", "a\u0000b"]]) {
  for (const bucket of ["allow", "ask", "deny"]) {
    const refused = setCommandBucket(tokens, bucket);
    assert.equal(refused.ok, false, `${JSON.stringify(tokens)} is refused as a ${bucket} rule`);
    assert.match(refused.message, /a permission rule cannot carry/);
  }
}
console.log("agent-permission-defaults-check passed for Claude and Codex.");
