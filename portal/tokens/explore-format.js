// Labels for the Explore panels, kept free of the DOM so they can be checked directly.
import { tokShort, shareLabel } from "./token-format.js";

// Spike causes group spikes, so the number of spikes is the sum over causes, not the cause count.
export function spikeCountLabel(causes) {
  const spikes = (causes || []).reduce((sum, cause) => sum + (cause.spikes || 0), 0);
  return `${spikes} spike${spikes === 1 ? "" : "s"}`;
}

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
];
