// Claude's `paired-skill-gate` adapter: reads a PreToolUse hook's input, lists the skills the
// session has loaded from its transcript, and writes the output that refuses the tool call.
// Translation only; whether to refuse is the caller's decision.
//
// Claude records a skill load two ways, both kept in the transcript file across context compaction
// (the file is appended to; compaction adds a summary record and removes nothing):
//   - a `Skill` tool call: an assistant record whose content has a tool_use block named "Skill",
//     with the skill's name in input.skill;
//   - a typed slash command: a user record whose text carries `<command-name>/<skill></command-name>`.
import fs from "node:fs";

const COMMAND_NAME = /<command-name>\/?([^<\s]+)<\/command-name>/g;

// Throws on input that is not a JSON object, so the caller can fail open.
function readHookInput(text) {
  const input = JSON.parse(text);
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("hook input is not a JSON object");
  const command = input.tool_name === "Bash" && typeof input.tool_input?.command === "string" ? input.tool_input.command : "";
  return { command, transcriptPath: typeof input.transcript_path === "string" ? input.transcript_path : null };
}

// Throws when the transcript cannot be read.
function loadedSkills({ transcriptPath }) {
  if (!transcriptPath) throw new Error("hook input names no transcript");
  const skills = new Set();
  for (const line of fs.readFileSync(transcriptPath, "utf8").split("\n")) {
    if (!line.trim()) continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    const content = record?.message?.content;
    if (record?.type === "assistant" && Array.isArray(content)) {
      for (const block of content) {
        if (block?.type === "tool_use" && block.name === "Skill" && typeof block.input?.skill === "string") skills.add(block.input.skill);
      }
    } else if (record?.type === "user") {
      for (const match of userText(content).matchAll(COMMAND_NAME)) skills.add(match[1]);
    }
  }
  return [...skills];
}

// The text a person typed. Tool results are left out: they echo files and command output, which can
// quote a command-name tag without anyone having run that command.
function userText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.filter((block) => block?.type === "text" && typeof block.text === "string").map((block) => block.text).join("\n");
}

function denyOutput({ reason }) {
  return JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } });
}

export const claudePairedSkillGate = Object.freeze({ readHookInput, loadedSkills, denyOutput });
