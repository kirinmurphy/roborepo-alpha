// Labels for the All data panels, kept free of the DOM so they can be checked directly.
import { tokShort, shareLabel } from "./token-format.js";

// The tool tables are built from tool results whose size was recorded. This says how much of all
// token use those results account for, so a table of small numbers is not read as the whole picture.
export function measuredResultShareLine(report) {
  const measured = (report.group_cost || []).reduce((sum, group) => sum + (group.total_tokens || 0), 0);
  const total = report.composition?.all?.total ?? 0;
  if (!(total > 0)) return "Measured tool results are the only tokens this table covers.";
  return `Measured tool results cover ${shareLabel(measured / total)} of all tokens (${tokShort(measured)} of ${tokShort(total)}).`;
}

export function causeLabel(cause) {
  const labels = {
    "mcp-bundle": "MCP bundle too large",
    "context-accumulation": "Context accumulation across many turns",
    "large-file-read": "Large file read",
    "unbounded-bash-output": "Unbounded Bash output",
    "big-prompt": "Large prompt",
    "large-tool-output": "Large tool output",
    "unknown": "Cause not measured",
  };
  return labels[cause] || cause;
}

export function readWarningLabel(type) {
  const labels = {
    "large_document_read": "Large document read",
    "repeated_document_read": "Repeated document read",
  };
  return labels[type] || type;
}

// Waste categories in display order; `key` matches report.waste categories.
export const WASTE_CATEGORIES = [
  { key: "loops", label: "Repeated commands" },
  { key: "reads", label: "Large or repeated reads" },
  { key: "spikes", label: "Spike excess", note: "turn size above the spike threshold" },
  { key: "testing", label: "Redundant full-suite runs", note: "no edit since the run before" },
  { key: "failing_reruns", label: "Failing reruns", note: "the full suite failed again the same way" },
];

// What a spike's cause means in plain words, and what it says about the session.
const SPIKE_STORIES = {
  "context-accumulation": "Long session, growing context: every model call re-sends the whole conversation so far",
  "unbounded-bash-output": "One huge command output landed in context",
  "large-file-read": "One huge file read landed in context",
  "large-tool-output": "One huge tool result landed in context",
  "mcp-bundle": "One huge MCP result landed in context",
  "big-prompt": "A very large prompt",
  unknown: "Cause not recorded: the size of the result before this step was not captured",
};

// One spike in plain terms: how big the step was, what it was made of, what ran just before it,
// and what kind of spike that makes it. `model_calls` and `parts` are absent on older captures, so
// each sentence appears only when its numbers were recorded.
export function spikeExplanation(spike) {
  const parts = spike.parts;
  const calls = spike.model_calls;
  const lines = [];
  if (parts && calls > 0) {
    const reread = calls === 1 ? `1 model call re-reading about ${tokShort(parts.reread)}` : `${calls} model calls, each re-reading about ${tokShort(parts.reread / calls)}`;
    lines.push(`${reread} tokens of context, plus ${tokShort(parts.new)} new and ${tokShort(parts.output)} output.`);
  } else if (parts) {
    const total = parts.reread + parts.new + parts.output;
    lines.push(`${total ? shareLabel(parts.reread / total) : "0%"} re-read context, ${tokShort(parts.new)} new, ${tokShort(parts.output)} output.`);
  }
  if (spike.result_chars != null) {
    lines.push(`Just before it, ${spike.result_tool ?? "a tool"} returned ${spike.result_chars.toLocaleString("en-US")} characters (about ${tokShort(spike.result_chars / 4)} tokens).`);
  }
  return {
    headline: `+${tokShort(spike.delta_tokens)} tokens in one step`,
    story: SPIKE_STORIES[spike.cause] ?? causeLabel(spike.cause),
    makeup: lines.join(" "),
    fix: spike.cause === "unknown" ? null : spike.hint ?? null,
    share: parts ? { reread: parts.reread, new: parts.new, output: parts.output } : null,
  };
}
