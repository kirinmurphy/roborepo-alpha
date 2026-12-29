// Claude's `paired-skill-gate` adapter: reads a PreToolUse hook's input, lists the skills the
// session has loaded from its transcript, and writes the output that refuses the tool call.
// Translation only; whether to refuse is the caller's decision.
import fs from "node:fs";
import { claudeSkillLoads } from "./skill-loads.mjs";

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
    for (const skill of claudeSkillLoads(record)) skills.add(skill);
  }
  return [...skills];
}

function denyOutput({ reason }) {
  return JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } });
}

export const claudePairedSkillGate = Object.freeze({ readHookInput, loadedSkills, denyOutput });
