#!/usr/bin/env node
// The plan-suite paired-skill gate: which commands it holds, the required set it reads from
// SKILL.md, each harness adapter against fixture hook input and transcripts, the fail-open paths,
// the real CLI, and the prefilter hook script that fronts it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GATED_SUBCOMMANDS, alwaysRequiredSkills, gatedSubcommand, missingRequiredSkills } from "../../modules/plan-suite/skill-gate.mjs";
import { plansSkillGateCommand, skillGateHookOutput } from "../cli/plans-skill-gate.mjs";
import { getHarnessProvider } from "../harnesses/registry.mjs";
import { codexPairedSkillGate } from "../harnesses/codex/paired-skill-gate.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "plans-skill-gate-"));
const write = (name, text) => {
  const file = path.join(tmp, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
};
const jsonl = (records) => `${records.map((record) => JSON.stringify(record)).join("\n")}\n`;

// --- Which commands are held ------------------------------------------------------------------

for (const sub of ["save", "approve", "promote", "start", "submit", "reopen", "close", "archive"]) {
  assert.ok(GATED_SUBCOMMANDS.includes(sub), `${sub} is gated`);
}
assert.equal(gatedSubcommand("roborepo plans promote abc --json"), "promote");
assert.equal(gatedSubcommand("cd /x && roborepo plans save $TMPDIR/p.md --json"), "save", "a chained command is found");
assert.equal(gatedSubcommand("ROBOREPO_X=1 env roborepo plans submit abc"), "submit", "leading assignments and prefix words are skipped");
assert.equal(gatedSubcommand("/usr/local/bin/roborepo plans close abc"), "close", "a path to roborepo counts");
assert.equal(gatedSubcommand("(cd x && roborepo plans submit p)"), "submit", "a subshell is looked into");
assert.equal(gatedSubcommand("{ roborepo plans close p; }"), "close", "a group is looked into");
assert.equal(gatedSubcommand("sudo roborepo plans archive p"), "archive");
assert.equal(gatedSubcommand("roborepo plans show abc"), null, "a read is not gated");
assert.equal(gatedSubcommand("roborepo plans validate abc --json"), null);
assert.equal(gatedSubcommand('git commit -m "roborepo plans save"'), null, "naming the command in another command's text is not running it");
assert.equal(gatedSubcommand("echo roborepo plans save"), null);
assert.equal(gatedSubcommand("echo 'example; roborepo plans save p.md'"), null, "a separator inside quotes does not start a command");
assert.equal(gatedSubcommand('git commit -m "fix: gate\n\nroborepo plans submit now refused"'), null, "a quoted newline does not start a command");
assert.equal(gatedSubcommand("echo example; roborepo plans save p.md"), "save", "an unquoted separator does");
assert.equal(gatedSubcommand('"roborepo" plans save p.md'), "save", "a quoted program name is still the program");
assert.equal(gatedSubcommand("roborepo plans \\\n  approve p --commit abc"), "approve", "a continued line is one command");
assert.equal(gatedSubcommand("bash -lc 'cd x && roborepo plans promote p'"), "promote", "a script given to a shell is read");
assert.equal(gatedSubcommand(`sh -c "bash -c 'roborepo plans close p'"`), "close", "so is a script inside a script");
assert.equal(gatedSubcommand("bash -lc 'echo \"roborepo plans promote p\"'"), null, "quoted text inside a script is still an argument");
assert.equal(gatedSubcommand("bash script.sh roborepo plans save"), null, "a shell run without -c has no script to read");
assert.equal(gatedSubcommand("out=$(roborepo plans save p.md --json)"), "save", "a command substitution is looked into");
assert.equal(gatedSubcommand("if true; then roborepo plans promote p; fi"), "promote");
assert.equal(gatedSubcommand("! roborepo plans close p"), "close");
assert.equal(gatedSubcommand("if roborepo plans save p.md; then echo ok; else roborepo plans show p; fi"), "save");
assert.equal(gatedSubcommand("while true; do roborepo plans submit p; done"), "submit");
assert.equal(gatedSubcommand("echo `roborepo plans archive p`"), "archive", "backticks are looked into");
assert.equal(gatedSubcommand("bash -c -- 'roborepo plans save p.md'"), "save", "the script may follow --");
assert.equal(gatedSubcommand("bash run.sh -c 'roborepo plans save p.md'"), null, "an option after a script file is the file's own");
assert.equal(gatedSubcommand("bash -c"), null, "a shell with no script");
const nested = (levels) => Array.from({ length: levels }).reduce((script) => `sh -c '${script.replaceAll("'", "'\\''")}'`, "roborepo plans save p.md");
assert.equal(gatedSubcommand(nested(3)), "save", "a script inside a script inside a script is read");
assert.equal(gatedSubcommand(nested(4)), null, "scripts are followed only so deep");
assert.equal(gatedSubcommand("echo 'unterminated; roborepo plans save p.md"), null, "an unterminated quote runs to the end");
assert.equal(gatedSubcommand("# don't forget\nroborepo plans save p.md"), "save", "a comment's apostrophe does not open a quote");
assert.equal(gatedSubcommand("echo x # ; roborepo plans save p.md"), null, "a comment is not a command");
assert.equal(gatedSubcommand("cat > p.md <<'EOF'\nWe don't gate reads.\nEOF\nroborepo plans save p.md"), "save",
  "the command after a heredoc is found, whatever the body holds");
assert.equal(gatedSubcommand("cat > p.md <<EOF\nroborepo plans save p.md\nRun `roborepo plans close p` (roborepo plans submit p)\nEOF"), null,
  "a heredoc body is text, not commands");
assert.equal(gatedSubcommand("cat <<-END > p.md\n\troborepo plans save p.md\n\tEND\nroborepo plans approve p"), "approve",
  "a <<- heredoc ends at its tab-indented terminator");
assert.equal(gatedSubcommand('grep x <<< "$out"\nroborepo plans save p.md'), "save", "a here-string is not a heredoc: the next line is still read");
assert.equal(gatedSubcommand("echo $#; roborepo plans save p.md"), "save", "a # inside a word starts no comment");
assert.equal(gatedSubcommand('echo "a \\" b"; roborepo plans save p.md'), "save", "an escaped quote does not close its quote");
assert.equal(gatedSubcommand("/usr/bin/env bash -lc 'roborepo plans close p'"), "close", "a path to a prefix word counts");
assert.equal(gatedSubcommand(""), null);
assert.equal(gatedSubcommand(undefined), null);

// --- The required set -------------------------------------------------------------------------

const table = (rows) => `# Skill\n\n## Paired Skills\n\n| Skill | Relationship | Load when | Contributes |\n| --- | --- | --- | --- |\n${rows.join("\n")}\n\n## Next\n`;
const skillsRoot = path.join(tmp, "skills");
write("skills/plan-x/SKILL.md", table([
  "| `always-a` | requires | **Always**: every run | x |",
  "| `anchored-b` | requires | At step 5 | x |",
  "| `optional-c` | recommends | Always | x |",
]));
write("skills/plan-y/SKILL.md", table(["| `always-d` | requires | Always | x |"]));
write("skills/plan-none/SKILL.md", "# No table\n");
assert.deepEqual(alwaysRequiredSkills(skillsRoot), new Map([["plan-none", []], ["plan-x", ["always-a"]], ["plan-y", ["always-d"]]]),
  "only Always requires rows count; anchored and recommends rows do not");
assert.deepEqual(missingRequiredSkills(["plan-x"], { skillsRoot }), [{ skill: "plan-x", missing: ["always-a"] }]);
assert.deepEqual(missingRequiredSkills(["plan-x", "always-a"], { skillsRoot }), []);
assert.deepEqual(missingRequiredSkills(["plan-x", "plan-y", "always-a"], { skillsRoot }), [{ skill: "plan-y", missing: ["always-d"] }],
  "the set is the union over every loaded lifecycle skill");
assert.deepEqual(missingRequiredSkills(["always-a", "other"], { skillsRoot }), [], "no lifecycle skill loaded, nothing required");

const real = alwaysRequiredSkills();
for (const skill of ["plan-promote", "plan-execute", "plan-review", "plan-close", "plan-archive"]) {
  assert.ok(real.get(skill)?.length > 0, `${skill} has Always required skills`);
}
assert.deepEqual(real.get("plan-write"), [], "plan-write anchors every row");
assert.ok(real.get("plan-promote").includes("test-harness"));

// --- Claude adapter ---------------------------------------------------------------------------

const claudeTranscript = write("claude.jsonl", jsonl([
  { type: "api-request-shape", shape: { system: "<command-name>/plan-y</command-name> and Skill always-d" } },
  { type: "user", message: { role: "user", content: "<command-message>plan-x</command-message>\n<command-name>/plan-x</command-name>\n<command-args>p</command-args>" } },
  { type: "user", message: { role: "user", content: [{ type: "tool_result", content: "<command-name>/always-a</command-name>" }] } },
  { type: "system", subtype: "compact_boundary" },
  null,
  { type: "assistant", message: { content: [{ type: "text", text: "loading" }, { type: "tool_use", name: "Skill", input: { skill: "other" } }] } },
  "not json",
]));
const claude = getHarnessProvider("claude");
assert.deepEqual(claude.adapters.pairedSkillGate.loadedSkills({ transcriptPath: claudeTranscript }).sort(), ["other", "plan-x"],
  "a typed slash command and a Skill call count; tool results and non-message records do not");

const claudeUnreadable = write("claude-unreadable.jsonl", jsonl([
  { type: "assistant", message: { content: [{ type: "tool_use", name: "Skill", input: { name: "renamed" } }, { type: "tool_use", name: "Skill", input: { skill: "other" } }] } },
]));
assert.deepEqual(claude.adapters.pairedSkillGate.loadedSkills({ transcriptPath: claudeUnreadable }), ["other"],
  "the gate skips a Skill call with no readable name and keeps the rest");

const claudeInput = (command, transcriptPath = claudeTranscript, tool = "Bash") =>
  JSON.stringify({ tool_name: tool, tool_input: { command }, transcript_path: transcriptPath, session_id: "s" });

const denied = skillGateHookOutput({ harness: "claude", input: claudeInput("roborepo plans promote p"), skillsRoot });
const deny = JSON.parse(denied).hookSpecificOutput;
assert.equal(deny.hookEventName, "PreToolUse");
assert.equal(deny.permissionDecision, "deny");
assert.match(deny.permissionDecisionReason, /plan-x requires always-a/, "the refusal names the lifecycle skill and the missing skill");
assert.match(deny.permissionDecisionReason, /recheck the work/);

const loadedAll = write("claude-loaded.jsonl", jsonl([
  { type: "user", message: { content: "<command-name>/plan-x</command-name>" } },
  { type: "assistant", message: { content: [{ type: "tool_use", name: "Skill", input: { skill: "always-a" } }] } },
]));
assert.equal(skillGateHookOutput({ harness: "claude", input: claudeInput("roborepo plans promote p", loadedAll), skillsRoot }), null, "all loaded: allowed");

const missingFile = path.join(tmp, "missing.jsonl");
assert.equal(skillGateHookOutput({ harness: "claude", input: claudeInput("roborepo plans show p", missingFile), skillsRoot }), null,
  "an ungated command is allowed without reading the transcript");
assert.equal(skillGateHookOutput({ harness: "claude", input: claudeInput("roborepo plans promote p", missingFile, "Read"), skillsRoot }), null,
  "a tool that runs no shell command is not gated");
const noLifecycle = write("claude-none.jsonl", jsonl([{ type: "assistant", message: { content: [{ type: "tool_use", name: "Skill", input: { skill: "always-a" } }] } }]));
assert.equal(skillGateHookOutput({ harness: "claude", input: claudeInput("roborepo plans save p.md", noLifecycle), skillsRoot }), null,
  "a session that loaded no lifecycle skill is not gated");

// --- Platform default and fail-open -----------------------------------------------------------

const noCapability = { manifest: { capabilities: ["hooks"] }, adapters: {} };
assert.equal(skillGateHookOutput({ harness: "fixture", input: claudeInput("roborepo plans promote p"), skillsRoot, provider: noCapability }), null,
  "a provider without the capability runs no gate");
assert.equal(skillGateHookOutput({ harness: "unknown", input: claudeInput("roborepo plans promote p"), skillsRoot }), null, "an unknown harness runs no gate");

const printed = (args, input) => {
  let out = "";
  plansSkillGateCommand(args, { input, write: (text) => { out += text; } });
  return out;
};
assert.equal(printed(["--harness", "claude"], "{not json"), "", "malformed input: silent allow");
assert.equal(printed(["--harness", "claude"], claudeInput("roborepo plans promote p", missingFile)), "", "unreadable transcript: silent allow");
assert.equal(printed(["--harness", "claude"], JSON.stringify({ tool_name: "Bash", tool_input: { command: "roborepo plans promote p" } })), "",
  "no transcript path: silent allow");
assert.equal(printed([], claudeInput("roborepo plans promote p")), "", "no harness argument: silent allow");

// --- Codex adapter ----------------------------------------------------------------------------

const codexTranscript = write("codex.jsonl", jsonl([
  { type: "session_meta", payload: { id: "codex-s" } },
  null,
  { type: "response_item", payload: { type: "message", role: "developer", content: [{ type: "input_text", text: "~/.codex/skills/always-d/SKILL.md" }] } },
  { type: "response_item", payload: { type: "function_call", name: "exec_command", arguments: "{\"cmd\":\"sed -n 1,200p /Users/me/.codex/skills/plan-y/SKILL.md\"}" } },
  { type: "response_item", payload: { type: "custom_tool_call", name: "exec", input: "await tools.exec_command({cmd:\"cat ~/.roborepo/skills/other/SKILL.md\"})" } },
  { type: "response_item", payload: { type: "local_shell_call", action: { command: ["bash", "-lc", "cat skills/also/SKILL.md"] } } },
  { type: "response_item", payload: { type: "function_call", name: "shell", arguments: JSON.stringify({ command: "type C:\\Users\\me\\.codex\\skills\\windows\\SKILL.md" }) } },
]));
const codex = getHarnessProvider("codex");
const codexLoads = ["also", "other", "plan-y", "windows"];

// A skill picked by name: Codex records the person's mention, then the skill's text as a message.
const codexByName = write("codex-by-name.jsonl", jsonl([
  { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "[$plan-y](/Users/me/.roborepo/skills/plan-y/SKILL.md) promote it" }] } },
  { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "<skill>\n<name>plan-y</name>\n<path>/Users/me/.roborepo/skills/plan-y/SKILL.md</path>\n---\nname: plan-y\n" }] } },
  { type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "<skill>\n<name>always-d</name>" }] } },
  { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "see <skill>\n<name>other</name>" }, null] } },
]));
assert.deepEqual(codex.adapters.pairedSkillGate.loadedSkills({ transcriptPath: codexByName }), ["plan-y"],
  "the skill text Codex adds for a by-name pick counts; a mention, an assistant message, and text that only quotes the header do not");
const byNameDenied = JSON.parse(skillGateHookOutput({
  harness: "codex",
  input: JSON.stringify({ tool_name: "exec_command", tool_input: { cmd: "roborepo plans submit p" }, transcript_path: codexByName }),
  skillsRoot,
})).hookSpecificOutput;
assert.match(byNameDenied.permissionDecisionReason, /plan-y requires always-d/, "a plan command picked by name is held to its required skills");
assert.deepEqual(codex.adapters.pairedSkillGate.loadedSkills({ transcriptPath: codexTranscript }).sort(), codexLoads,
  "any tool call naming a SKILL.md path counts, with either separator; messages listing skill paths do not");

// Codex's exec_command sends its command as `cmd`; the other shell tools send `command`.
const codexInput = (cmd, extra = {}) => JSON.stringify({ tool_name: "exec_command", tool_input: { cmd }, transcript_path: codexTranscript, session_id: "codex-s", ...extra });
const codexRead = codex.adapters.pairedSkillGate.readHookInput(codexInput(["bash", "-lc", "cd x && roborepo plans submit p --json"]));
assert.equal(gatedSubcommand(codexRead.command), "submit", "a shell argv's script is the command");
const codexCommand = (cmd) => codex.adapters.pairedSkillGate.readHookInput(codexInput(cmd)).command;
assert.equal(gatedSubcommand(codexCommand(["bash", "-lc", "roborepo plans promote p", "runner"])), "promote",
  "the script is the word after -c, whatever follows it");
assert.equal(gatedSubcommand(codexCommand(["roborepo", "plans", "save", "/tmp/p.md"])), "save", "a plain argv is read as its words");
assert.equal(gatedSubcommand(codexCommand(["git", "commit", "-m", "done; roborepo plans save p.md"])), null,
  "an argv word stays one word, whatever it holds");
assert.equal(gatedSubcommand(codexCommand(["roborepo", "plans", "save", "p.md", "-c", "x"])), "save", "only a shell's -c names a script");
const codexDenied = JSON.parse(skillGateHookOutput({ harness: "codex", input: codexInput("roborepo plans submit p"), skillsRoot })).hookSpecificOutput;
assert.equal(codexDenied.permissionDecision, "deny", "exec_command's cmd is gated");
assert.match(codexDenied.permissionDecisionReason, /plan-y requires always-d/);
const shellInput = JSON.stringify({ tool_name: "shell", tool_input: { command: "roborepo plans close p" }, transcript_path: codexTranscript });
assert.equal(JSON.parse(skillGateHookOutput({ harness: "codex", input: shellInput, skillsRoot })).hookSpecificOutput.permissionDecision, "deny",
  "a shell tool's command is gated");

const located = codexPairedSkillGate({ locate: (sessionId) => (sessionId === "codex-s" ? codexTranscript : null) });
assert.deepEqual(located.loadedSkills(located.readHookInput(JSON.stringify({ tool_name: "shell", tool_input: { command: "x" }, session_id: "codex-s" }))).sort(),
  codexLoads, "without a transcript path, the session id locates the rollout");
assert.throws(() => located.loadedSkills({ transcriptPath: null, sessionId: "nope" }), /no transcript/);

// --- The real CLI, against the shipped skills -------------------------------------------------

const promoteOnly = write("claude-promote.jsonl", jsonl([{ type: "user", message: { content: "<command-name>/plan-promote</command-name>" } }]));
const cli = spawnSync(process.execPath, [path.join(repoRoot, "scripts/cli/main.mjs"), "plans", "skill-gate", "--harness", "claude"], {
  input: claudeInput("roborepo plans promote p --json", promoteOnly),
  encoding: "utf8",
});
assert.equal(cli.status, 0, cli.stderr);
const cliReason = JSON.parse(cli.stdout).hookSpecificOutput.permissionDecisionReason;
assert.match(cliReason, /plan-promote requires .*test-harness/, "the shipped plan-promote requires test-harness");

// --- The prefilter hook script ----------------------------------------------------------------

const prefilter = path.join(repoRoot, "globals/packages/plan-suite/hooks/plan-skill-gate.mjs");
const fakeBin = path.join(tmp, "bin");
const marker = path.join(tmp, "roborepo-started");
write("bin/roborepo", `#!/bin/sh\necho "$@" > "${marker}"\ncat > /dev/null\necho '{"gate":"ran"}'\n`);
fs.chmodSync(path.join(fakeBin, "roborepo"), 0o755);
const runPrefilter = (input) => spawnSync(process.execPath, [prefilter, "claude"], {
  input,
  encoding: "utf8",
  env: { ...process.env, PATH: `${fakeBin}${path.delimiter}${process.env.PATH}` },
});

const quiet = runPrefilter(claudeInput("npm test"));
assert.equal(quiet.status, 0);
assert.equal(quiet.stdout, "");
assert.ok(!fs.existsSync(marker), "a command that does not name roborepo plans never starts roborepo");
for (const input of [
  JSON.stringify({ tool_name: "Bash", tool_input: { command: "ls" }, cwd: "/w/roborepo/plans-skill-gate", transcript_path: "/t/-w-roborepo-plans-x/s.jsonl" }),
  claudeInput("cat ~/.roborepo/plans/plans-config.json"),
]) {
  runPrefilter(input);
  assert.ok(!fs.existsSync(marker), "a path that holds both words is not a plans command");
}

const relayed = runPrefilter(claudeInput("roborepo plans promote p"));
assert.equal(relayed.status, 0);
assert.equal(relayed.stdout.trim(), '{"gate":"ran"}', "the gate's output is relayed");
assert.equal(fs.readFileSync(marker, "utf8").trim(), "plans skill-gate --harness claude");

// The prefilter sees the command JSON-encoded, where a quote, a tab, or an argv boundary sits
// between the two words.
for (const [label, input] of [
  ["a quoted program name", claudeInput('"roborepo" plans save p.md')],
  ["a tab between the words", claudeInput("roborepo\tplans save p.md")],
  ["a long run of spaces between the words", claudeInput(`roborepo${" ".repeat(40)}plans save p.md`)],
  ["an argv command", JSON.stringify({ tool_name: "shell", tool_input: { command: ["roborepo", "plans", "save", "p.md"] } })],
]) {
  fs.rmSync(marker, { force: true });
  assert.equal(runPrefilter(input).stdout.trim(), '{"gate":"ran"}', `${label} reaches the gate`);
  assert.ok(fs.existsSync(marker), `${label} starts roborepo`);
}

// Quotes arrive JSON-escaped, the case where a careless pattern retries every split of the run.
fs.rmSync(marker, { force: true });
const quoteRun = spawnSync(process.execPath, [prefilter, "claude"], {
  input: claudeInput(`echo roborepo${'"'.repeat(5000)} done`),
  encoding: "utf8",
  timeout: 5000,
  env: { ...process.env, PATH: `${fakeBin}${path.delimiter}${process.env.PATH}` },
});
assert.equal(quoteRun.status, 0, "a long run of quotes after roborepo is scanned in time");
assert.ok(!fs.existsSync(marker), "and, without plans after it, never starts roborepo");

assert.equal(runPrefilter("").status, 0, "empty input exits 0");

fs.rmSync(tmp, { recursive: true, force: true });
console.log("plans-skill-gate-check: ok");
