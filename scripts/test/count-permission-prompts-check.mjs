#!/usr/bin/env node
// The permission-prompt counter over a synthetic Claude transcript tree: which results count as a
// prompt, what caused each one, which command pattern it belongs to, and that the CLI reads a
// --root tree and keeps to its date window.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { causeOf, countPrompts, patternOf } from "../dev/count-permission-prompts.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const script = path.join(repoRoot, "scripts", "dev", "count-permission-prompts.mjs");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-count-prompts-"));

// The counter groups by local day, so each timestamp is local noon.
const localNoon = (day) => new Date(`${day}T12:00:00`).toISOString();
const DAY = localNoon("2026-12-02");
const NEXT_DAY = localNoon("2026-12-03");
const OUTSIDE = localNoon("2026-11-20");

let uuid = 0;
function call(id, tool, input, decision, { ts = DAY, session = "s1", hookStdout = null, hookCommand = null, result = "ok" } = {}) {
  const lines = [
    { type: "assistant", uuid: `a${++uuid}`, timestamp: ts, sessionId: session, message: { content: [{ type: "tool_use", id, name: tool, input }] } },
  ];
  if (hookStdout) {
    lines.push({
      type: "attachment",
      uuid: `h${++uuid}`,
      timestamp: ts,
      sessionId: session,
      attachment: { type: "hook_success", toolUseID: id, hookEvent: "PreToolUse", stdout: JSON.stringify(hookStdout), command: hookCommand },
    });
  }
  lines.push({
    type: "user",
    uuid: `u-${id}`,
    timestamp: ts,
    sessionId: session,
    permissionDecision: decision,
    message: { content: [{ type: "tool_result", tool_use_id: id, content: result }] },
  });
  return lines;
}

const guardAsk = (reason) => ({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: reason } });
const PUSH_GUARD = 'node "$HOME/.claude/hooks/protected-branch-push.mjs"';
const once = { decision: "accept", source: "user_temporary", grantScope: "once" };

const main = [
  // Prompted by the push guard, allowed once.
  ...call("t1", "Bash", { command: "python3 - <<'EOF'\nprint('git push')\nEOF" }, once, {
    hookStdout: guardAsk("roborepo: cannot check this `git push`: it runs behind a wrapper."),
    hookCommand: PUSH_GUARD,
  }),
  // Prompted by the delete guard, allowed once.
  ...call("t2", "Bash", { command: 'S=$(mktemp -d); rm -rf "$S"' }, once, {
    hookStdout: guardAsk("roborepo: `rm -rf` deletes in /repo, which has protected branch \"main\" checked out."),
    hookCommand: PUSH_GUARD,
  }),
  // Prompted by a settings ask rule, rejected.
  ...call("t3", "Bash", { command: "git checkout -- README.md" }, { decision: "reject", source: "user_reject", reasonCode: "rule:userSettings" }),
  // Prompted by an ask rule, aborted, on the next day.
  ...call("t4", "Bash", { command: "roborepo skill audit --check" }, { decision: "reject", source: "user_abort", reasonCode: "rule:userSettings" }, { ts: NEXT_DAY }),
  // Refused by a hook: no prompt, counted as a refusal.
  ...call("t5", "Bash", { command: "git merge origin/feature" }, { decision: "reject", source: "hook", reasonType: "hook", reasonCode: "hook:PreToolUse" }, {
    result: "PreToolUse:Bash hook error: roborepo: `git merge origin/feature` would bring other commits into protected branch \"main\".",
  }),
  // Ran in the sandbox under an allow rule: no prompt.
  ...call("t6", "Bash", { command: "ls" }, { decision: "accept", source: "config", reasonType: "rule", ruleSource: "projectSettings" }),
  // Approved by the auto-mode classifier: no prompt.
  ...call("t7", "Bash", { command: "npm test" }, { decision: "accept", source: "config", reasonType: "classifier" }),
  // A question tool's answer: no permission prompt.
  ...call("t8", "AskUserQuestion", { questions: [] }, once),
  // A non-Bash prompt.
  ...call("t9", "EnterWorktree", { path: "/w" }, { ...once, reasonCode: "safetyCheck" }, { session: "s2" }),
  // Outside the window.
  ...call("t10", "Bash", { command: "git push" }, once, { ts: OUTSIDE }),
];

const projectDir = path.join(root, "-repo");
fs.mkdirSync(path.join(projectDir, "s1", "subagents"), { recursive: true });
const mainFile = path.join(projectDir, "s1.jsonl");
fs.writeFileSync(mainFile, main.map((line) => JSON.stringify(line)).join("\n") + "\n");
// A resumed session copies the history: the same entries again must not count twice.
const copyFile = path.join(projectDir, "s1-resumed.jsonl");
fs.writeFileSync(copyFile, main.map((line) => JSON.stringify(line)).join("\n") + "\n");
// A subagent transcript, two folders down.
const subagentFile = path.join(projectDir, "s1", "subagents", "agent-1.jsonl");
const subagent = call("t11", "Bash", { command: "git -C $TMPDIR/fx/work push origin main" }, { ...once, reasonCode: "sandboxOverride" }, { session: "s1" });
fs.writeFileSync(subagentFile, subagent.map((line) => JSON.stringify(line)).join("\n") + "\n");

const window = { since: "2026-12-01", until: "2026-12-05" };
const report = countPrompts([mainFile, copyFile, subagentFile], window);
const keyed = (rows) => Object.fromEntries(rows.map((row) => [row.key, row.count]));

assert.equal(report.prompts.total, 6, "t1-t4, t9, t11 are prompts; refusals, allow rules, the classifier, question tools, and the copy are not");
assert.equal(report.bash.total, 5);
assert.deepEqual(keyed(report.byOutcome), { allowed: 4, rejected: 1, aborted: 1 });
assert.deepEqual(keyed(report.byDay), { "2026-12-02": 5, "2026-12-03": 1 });
assert.deepEqual(keyed(report.bashByCause), { "push guard": 1, "delete guard": 1, "ask rule": 2, other: 1 });
assert.deepEqual(keyed(report.bashByPattern), {
  "heredoc-interpreter": 1,
  "variable-delete": 1,
  "git-checkout-files": 1,
  "roborepo-read-only": 1,
  "git-fixture": 1,
});
assert.deepEqual(keyed(report.otherByTool), { EnterWorktree: 1 });
assert.equal(report.refusalsByReason.length, 1);
assert.match(report.refusalsByReason[0].key, /^roborepo: `…` would bring other commits/, "the hook-error prefix and the command are dropped from the reason");
assert.equal(report.prompts.sessions, 2);

// Deleting a remote branch is the push guard's question, not the delete guard's.
assert.equal(causeOf({ command: PUSH_GUARD, reason: "roborepo: this push deletes feature from origin. Confirm this push does not reach main." }, {}), "push guard");

// Pattern groups for commands the fixture does not cover.
assert.equal(patternOf("rm .claude/launch.json && roborepo git worktrees cleanup"), "leftover-delete");
assert.equal(patternOf("git pull --ff-only"), "update-main");
assert.equal(patternOf('git push origin "$BRANCH"'), "expanded-push");
assert.equal(patternOf("git switch -c feature"), "raw-branch");
assert.equal(patternOf("git status"), "other");

// The CLI walks --root, including subagent folders, and prints the same data as JSON.
const cli = spawnSync(process.execPath, [script, "--root", root, "--since", window.since, "--until", window.until, "--json"], { encoding: "utf8" });
assert.equal(cli.status, 0, cli.stderr);
const fromCli = JSON.parse(cli.stdout);
assert.equal(fromCli.transcripts, 3);
assert.equal(fromCli.prompts.total, 6);

// Bad dates are refused with a usage message.
const bad = spawnSync(process.execPath, [script, "--root", root, "--since", "12/01/2026"], { encoding: "utf8" });
assert.equal(bad.status, 2);
assert.match(bad.stderr, /YYYY-MM-DD/);

fs.rmSync(root, { recursive: true, force: true });
console.log("count-permission-prompts-check: ok");
