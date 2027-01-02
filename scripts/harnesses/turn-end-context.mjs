// The `turn-end-context` adapter for harnesses whose hooks speak the shared shape: JSON input with
// `prompt`, `session_id`, and `cwd`, and at the end of a turn `agent_id` (a subagent's turn) and
// `background_tasks` (work still running). `typed` restores the prompt as the person typed it, for a
// harness that changes it before the hook runs. `isWake` recognises a prompt the harness wrote itself,
// for one whose message hook also runs on those. `hookOutput` is for a harness that continues a turn another way. Translation only; what to
// say is the caller's decision.
export function turnEndContextAdapter({ typed = (prompt) => prompt, isWake = () => false, hookOutput = additionalContext } = {}) {
  const string = (value) => (typeof value === "string" && value.trim() ? value : null);
  return Object.freeze({
    // Throws on input that is not a JSON object, so the caller can stay silent on malformed input.
    readHookInput(text) {
      const input = JSON.parse(text);
      if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("hook input is not a JSON object");
      const prompt = string(input.prompt) ?? "";
      return {
        prompt: typed(prompt),
        wake: isWake(prompt),
        sessionId: string(input.session_id),
        cwd: string(input.cwd),
        busy: Boolean(string(input.agent_id)) || input.background_tasks?.length > 0,
      };
    },
    hookOutput,
  });
}

function additionalContext({ context }) {
  return JSON.stringify({ hookSpecificOutput: { hookEventName: "Stop", additionalContext: context } });
}
