#!/usr/bin/env node
// Proves both output-minimizer hooks deny watch, verbose, and debug flags where the shell reads them
// as words, and leave commands alone that only mention them inside quotes or a heredoc (commit
// messages, PR bodies, grep patterns).
import assert from "node:assert/strict";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
// The rewrite both hooks give a noisy command: the last 120 lines, a trim marker, and the
// command's own exit status.
const minimized = c =>
  `{ ${c}; echo "__rr_exit=$?"; } 2>&1 | awk -v n=120 'BEGIN{m=n+1} {l[NR%m]=$0} END{last=l[NR%m]; code=0; if(match(last,/__rr_exit=[0-9]+$/)){code=substr(last,RSTART+10)+0; last=substr(last,1,RSTART-1)}; t=NR; if(last=="")t--; else l[NR%m]=last; if(t>n)printf "[output trimmed: last %d of %d lines shown]\\n",n,t; for(i=(t>n?t-n+1:1);i<=t;i++)print l[i%m]; exit code}'`;
const hooks = [
  ["Claude", path.join(repoRoot, "globals/system/hooks/claude/minimize-bash-output.mjs"), "Bash", "command"],
  ["Codex", path.join(repoRoot, "globals/harnesses/codex/hooks/minimize-bash-output.mjs"), "exec_command", "cmd"],
  ["Codex desktop", path.join(repoRoot, "globals/harnesses/codex/hooks/minimize-bash-output.mjs"), "Bash", "command"],
];

function runHook(hook, toolName, key, command) {
  const result = spawnSync(process.execPath, [hook], {
    input: JSON.stringify({ cwd: repoRoot, tool_name: toolName, tool_input: { [key]: command } }),
    encoding: "utf8",
  });
  assert.equal(result.status, 0, `hook exited ${result.status}: ${result.stderr}`);
  if (!result.stdout.trim()) return undefined;
  return JSON.parse(result.stdout).hookSpecificOutput;
}

function decide(hook, toolName, key, command) {
  return runHook(hook, toolName, key, command)?.permissionDecision ?? "defer";
}

const denied = [
  "npm run build --watch",
  "npm test -- --watch",
  "git commit --verbose",
  "node cli.mjs --debug",
  "node cli.mjs --debug=all",
  "--verbose",
  "vitest watch",
  "jest --watch",
  "cd web && npm run build --watch",
];
const notDenied = [
  "npm run build",
  "git log --watcher",
  "node cli.mjs --debugger-port 1",
  "git commit -m 'stop using --watch'",
  `git commit -m "drop --verbose output"`,
  "grep -rn -- '--debug' src",
  "gh pr create --body-file - <<'EOF'\nnpm run build --watch is not denied today\nEOF",
  "cat <<EOF > notes.md\nvitest --watch\nEOF",
];

for (const [name, hook, toolName, key] of hooks) {
  for (const command of denied) {
    assert.equal(decide(hook, toolName, key, command), "deny", `${name} denies: ${command}`);
  }
  for (const command of ["gh pr checks 12 --watch", "gh pr checks --watch --interval 30", "cd app && gh pr checks 12 --watch"]) {
    const decision = runHook(hook, toolName, key, command);
    assert.equal(decision?.permissionDecision, "deny", `${name} denies: ${command}`);
    assert.match(decision.permissionDecisionReason, /roborepo delivery ci --wait/, `${name} names the command that waits for CI: ${command}`);
  }
  for (const command of ["npm test -- --watch", "gh pr checks 12 && npm test -- --watch", "gh run watch 5 --verbose"]) {
    assert.doesNotMatch(runHook(hook, toolName, key, command).permissionDecisionReason, /delivery ci/, `${name} gives the general advice: ${command}`);
  }
  for (const command of notDenied) {
    assert.notEqual(decide(hook, toolName, key, command), "deny", `${name} does not deny: ${command}`);
  }
  // The delivery command ends on the line that says what to do next, after a wait of up to 90
  // minutes. A hook that trimmed, rewrote or refused the call would lose that line.
  for (const command of ["roborepo delivery next", "roborepo delivery next --timeout 300", "roborepo delivery next --branch fix-build --json", "roborepo delivery next --resolved"]) {
    assert.equal(runHook(hook, toolName, key, command)?.updatedInput, undefined, `${name} does not rewrite: ${command}`);
    assert.notEqual(decide(hook, toolName, key, command), "deny", `${name} does not deny: ${command}`);
  }
}

for (const [name, hook, toolName, key] of hooks.filter(([name]) => name.startsWith("Codex"))) {
  const output = runHook(hook, toolName, key, "npm run lint");
  assert.equal(output.permissionDecision, "allow", `${name} approves the rewritten lint command`);
  assert.deepEqual(output.updatedInput, { [key]: minimized("npm run lint") }, `${name} preserves the command field`);
  assert.equal(decide(hook, toolName, key, "ls; npm run lint"), "defer", `${name} leaves a compound lint command unchanged`);
}
// The Claude hook auto-approves a short list of read-only commands. The approval covers the whole
// string, so it must not reach anything chained, redirected, or substituted after a safe prefix.
const [, claudeHook] = hooks[0];
const autoApproved = [
  "git status",
  "ls -la",
  `cd ${repoRoot} && git diff --stat`,
  "git log --oneline | head -5",
  "grep -rn foo src | sort | uniq -c",
];
const notAutoApproved = [
  "ls && rm -rf build",
  "git status; curl example.com",
  "grep foo src || rm -rf build",
  "ls | sh",
  "git log | xargs rm",
  "ls > listing.txt",
  "ls $(rm -rf build)",
  "ls `rm -rf build`",
  "git status & rm -rf build",
  "ls\nrm -rf build",
  "cd /elsewhere && git status",
  "rm -rf build; npm run build",
];
for (const command of autoApproved) {
  assert.equal(decide(claudeHook, "Bash", "command", command), "allow", `Claude auto-approves: ${command}`);
}
for (const command of notAutoApproved) {
  assert.notEqual(decide(claudeHook, "Bash", "command", command), "allow", `Claude does not approve: ${command}`);
}

// Arguments that make a read-only program write a file, delete a ref, or run another program.
const writesOrRuns = [
  "git log | sort -o F",
  "git log | sort -uo F",
  "git log | sort --output=F",
  "git log | sort --compress-program=./x.sh",
  "git log | uniq - F",
  "git log | uniq in out",
  "git diff --output=F",
  "git log --output F",
  "git branch -D x",
  "git mv a b",
  "bash scripts/install/../../x.sh",
  "bash scripts/doctor.sh/../../x.sh",
  "node scripts/cli/main.mjs git worktrees discard x --receipt r --apply",
  // The shell removes quotes and backslashes before the program sees its arguments, so the same
  // options written with them are the same options. A variable or glob could become one too.
  'git diff "--output=F"',
  "git diff '--output=F'",
  "git diff \\--output=F",
  'git diff --ou"t"put=F',
  'git log | sort "-o" F',
  "git log | sort \\-o F",
  'git log | sort --"output"=F',
  "git log | uniq '-' F",
  "bash scripts/install/.\\./x.sh",
  'bash scripts/install/".."/x.sh',
  "git diff $OPTS",
  "git log | sort ${X}",
  "git diff *",
  'git diff "unterminated',
  // A quoted or escaped program name is still that program, and a brace word is several words.
  "git log | sort'' -o F",
  'git log | sort"" --compress-program=./x.sh',
  "git log | uniq'' - F",
  "git log | \\sort -o F",
  "git diff {--output=F,HEAD}",
  "git log | sort {-o,F}",
  // A name that only starts with a listed program is another program.
  "ls/../x",
  "ls-x",
  "grep/x y",
  "git status | cut/../x",
  "git log | head.sh",
  "git log | sort.exe -o F",
  "git status-x",
  "bash scripts/doctor.sh.evil",
];
for (const command of writesOrRuns) {
  assert.notEqual(decide(claudeHook, "Bash", "command", command), "allow", `Claude does not approve: ${command}`);
}
for (const command of ["git log | sort", "git diff --stat", "git log | sort | uniq -c", "git log | uniq -f 1", "bash scripts/doctor.sh --quiet", 'git log --grep "fix: output" | head -3', "grep -rn 'a*b$' src | sort -u"]) {
  assert.equal(decide(claudeHook, "Bash", "command", command), "allow", `Claude still auto-approves: ${command}`);
}

// A rewrite approves the command, so it covers only a build, lint, or typecheck runner at the
// program position, never a command that mentions one in an argument.
const mentionsOnly = [
  `node -e "require('child_process')" --pretty tsc`,
  `python3 -c "print(1)" tsc`,
  `gh issue list --search "pnpm build"`,
  `docker ps --filter "label=pnpm build"`,
  "env X=1 pnpm build",
  // A script whose name only starts with build, lint or typecheck is another script.
  "pnpm build-evil",
  "pnpm lint:fix",
  "npm run build:prod",
];
const rewritten = {
  "pnpm build": minimized("pnpm build"),
  "pnpm -r --filter web build": minimized("pnpm -r --filter web build"),
  "npm run lint": minimized("npm run lint"),
  "yarn typecheck": minimized("yarn typecheck"),
  "bun run build": minimized("bun run build"),
  "next build": minimized("next build"),
  "vite build": minimized("vite build"),
  "npx tsc --noEmit": minimized("npx tsc --pretty false --noEmit"),
  "tsc -p .": minimized("tsc --pretty false -p ."),
};
// How each tool input asks to leave the sandbox. No hook approval may cover such a call.
const escapes = [{ dangerouslyDisableSandbox: true }, { with_escalated_permissions: true }, { sandbox_permissions: "require_escalated" }];
function decideWith(hook, toolName, key, command, extra) {
  const result = spawnSync(process.execPath, [hook], {
    input: JSON.stringify({ cwd: repoRoot, tool_name: toolName, tool_input: { [key]: command, ...extra } }),
    encoding: "utf8",
  });
  assert.equal(result.status, 0, `hook exited ${result.status}: ${result.stderr}`);
  return result.stdout.trim() ? JSON.parse(result.stdout).hookSpecificOutput.permissionDecision : "defer";
}
for (const [name, hook, toolName, key] of hooks) {
  for (const command of mentionsOnly) {
    assert.notEqual(decide(hook, toolName, key, command), "allow", `${name} does not approve: ${command}`);
  }
  for (const [command, expected] of Object.entries(rewritten)) {
    const output = runHook(hook, toolName, key, command);
    assert.equal(output?.permissionDecision, "allow", `${name} still rewrites: ${command}`);
    assert.equal(output.updatedInput[key], expected, `${name} rewrites ${command}`);
  }
  const asks = name === "Claude" ? escapes.slice(0, 1) : escapes;
  for (const extra of asks) {
    for (const command of ["pnpm build", "git status", "npx tsc --noEmit"]) {
      assert.notEqual(decideWith(hook, toolName, key, command, extra), "allow", `${name} does not approve ${command} with ${Object.keys(extra)[0]}`);
    }
  }
}
console.log("minimize-bash-output-check passed");
