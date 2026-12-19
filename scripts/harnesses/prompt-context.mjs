// The `prompt-context` adapter for harnesses whose prompt hook speaks the shared shape: JSON input
// with `prompt`, `session_id`, and `cwd`, and `additionalContext` in the output for text the agent
// sees with the message. `typed` restores the prompt as the person typed it, for a harness that
// changes it before the hook runs. Translation only; what to say is the caller's decision.
export function promptContextAdapter({ typed = (prompt) => prompt } = {}) {
  const string = (value) => (typeof value === "string" && value.trim() ? value : null);
  return Object.freeze({
    // Throws on input that is not a JSON object, so the caller can stay silent on malformed input.
    readHookInput(text) {
      const input = JSON.parse(text);
      if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("hook input is not a JSON object");
      return { prompt: typed(string(input.prompt) ?? ""), sessionId: string(input.session_id), cwd: string(input.cwd) };
    },
    hookOutput: ({ context }) => JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: context } }),
  });
}
