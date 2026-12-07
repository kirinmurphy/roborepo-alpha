// Codex's `paired-skill-gate` adapter: reads a PreToolUse hook's input, lists the skills the session
// has loaded from its rollout transcript, and writes the output that refuses the tool call.
// Translation only; whether to refuse is the caller's decision.
//
// Codex has no skill tool: an agent loads a skill by reading its SKILL.md with a shell command. Any
// earlier tool call whose arguments name `skills/<skill>/SKILL.md` counts as a load of <skill>,
// however the file was read (cat, sed, an exec script). The match is deliberately broad: for a
// backstop, a false allow costs less than refusing an agent that did read the skill. Messages are
// not scanned, because the rules and skill listing Codex sends name SKILL.md paths of skills
// nobody loaded.
import fs from "node:fs";

const SHELL_TOOLS = new Set(["Bash", "bash", "exec_command", "shell", "local_shell"]);
// Either separator, so Windows paths count too; arguments are matched in their JSON-escaped form,
// where one backslash reads as two.
const SKILL_FILE = /skills(?:\/|\\+)([A-Za-z0-9._-]+)(?:\/|\\+)SKILL\.md/g;
// Rollout records of a tool call: function_call, custom_tool_call, local_shell_call.
const TOOL_CALL = /_call$/;

// `locate(sessionId)` finds a session's rollout when the hook input carries no transcript path.
export function codexPairedSkillGate({ locate }) {
  // Throws on input that is not a JSON object, so the caller can fail open.
  function readHookInput(text) {
    const input = JSON.parse(text);
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("hook input is not a JSON object");
    const toolInput = input.tool_input || input.toolInput || {};
    return {
      // exec_command sends the command as `cmd`; the other shell tools as `command`.
      command: SHELL_TOOLS.has(input.tool_name || input.toolName) ? commandText(toolInput.command ?? toolInput.cmd) : "",
      transcriptPath: typeof input.transcript_path === "string" ? input.transcript_path : null,
      sessionId: typeof input.session_id === "string" ? input.session_id : null,
    };
  }

  // Throws when no transcript can be found or read.
  function loadedSkills({ transcriptPath, sessionId }) {
    const file = transcriptPath || locate(sessionId);
    if (!file) throw new Error("no transcript for this session");
    const skills = new Set();
    for (const line of fs.readFileSync(file, "utf8").split("\n")) {
      if (!line.trim()) continue;
      let record;
      try {
        record = JSON.parse(line);
      } catch {
        continue;
      }
      const payload = record?.payload;
      if (record?.type !== "response_item" || !TOOL_CALL.test(payload?.type || "")) continue;
      const args = JSON.stringify(payload.arguments ?? payload.input ?? payload.action ?? "");
      for (const match of args.matchAll(SKILL_FILE)) skills.add(match[1]);
    }
    return [...skills];
  }

  function denyOutput({ reason }) {
    return JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } });
  }

  return Object.freeze({ readHookInput, loadedSkills, denyOutput });
}

// Codex sends a shell command as one string or as argv. For a shell's argv (["bash", "-lc",
// "<script>", ...]) the word after the `-c` option is the command, whatever follows it; any other
// argv is read as its words.
function commandText(command) {
  if (typeof command === "string") return command;
  if (!Array.isArray(command) || !command.every((word) => typeof word === "string")) return "";
  const option = command.findIndex((word, index) => index > 0 && /^-\w*c$/.test(word));
  if (option > 0 && option + 1 < command.length) return command[option + 1];
  return command.join(" ");
}
