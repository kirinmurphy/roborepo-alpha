// OpenCode's `session-title` adapter. The RoboRepo plugin runs plan-suite's UserPromptSubmit hook
// with Claude-shaped input (`prompt`, and `session_title` when the session has a title), and
// applies the hook's `hookSpecificOutput.sessionTitle` through OpenCode's session API. So both ends
// speak Claude's shape, with one difference: OpenCode expands a slash command before the hook runs.
import { typedPrompt } from "./typed-prompt.mjs";

function readHookInput(text) {
  const input = JSON.parse(text);
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("hook input is not a JSON object");
  return {
    prompt: typeof input.prompt === "string" ? typedPrompt(input.prompt) : "",
    title: typeof input.session_title === "string" && input.session_title.trim() ? input.session_title : null,
  };
}

function hookOutput({ title }) {
  return JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", sessionTitle: title } });
}

export const opencodeSessionTitle = Object.freeze({ readHookInput, hookOutput });
