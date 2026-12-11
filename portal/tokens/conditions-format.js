export const EVENT_NAMES = { spike: "spikes", loop: "loops", "read-warning": "read warnings" };
export const DIMENSION_NAMES = { model: "Models", repo: "Repos", harness: "Harnesses", packages: "Configured packages", skills: "Available skills", resources: "Packages and skills" };
export const PROBLEM_KINDS = Object.keys(EVENT_NAMES);

export function percent(value) {
  return value == null ? "unavailable" : `${Math.round(value * 100)}%`;
}

export function repositoryLabel(value) {
  return value ? value.split("/").at(-1) : "Repo unknown";
}

export function conditionName(row) {
  return row.dimension === "repo" ? repositoryLabel(row.value) : row.value;
}

export function comparisonPresentation(row) {
  const event = EVENT_NAMES[row.event_kind] ?? row.event_kind;
  const raw = `${row.with_affected}/${row.with_condition} with · ${row.without_affected}/${row.without_condition} without`;
  if (!row.comparison_available) return { state: "unavailable", label: `Cannot compare ${event}`, detail: row.coverage === 0 ? "Condition data is missing." : "A known comparison group is missing.", raw };
  // A withheld percentage is insufficient evidence, never evidence of no difference.
  if (!row.percent_available || row.relative_delta == null) return {
    state: "thin", label: `${event}: ${raw}`, detail: "Too little evidence for a percentage comparison.", raw,
  };
  if (Math.abs(row.relative_delta) < (row.policy?.display_band ?? 0.2)) return { state: "neutral", label: `No clear difference in ${event}`, detail: "Rates fall within the display band.", raw };
  const state = row.relative_delta < 0 ? "fewer" : "more";
  return { state, label: `${percent(Math.abs(row.relative_delta))} ${state} ${event}`, detail: "Association only; tasks and other conditions may differ.", raw };
}

export function sessionKey(row) {
  return JSON.stringify([row.harness, row.session_id]);
}

export function problemLabel(row) {
  if (row.kind === "read-warning") return (row.warning_type ?? "Read warning").replaceAll("_", " ");
  return row.kind === "loop" ? `Loop · ${row.tool ?? "tool unknown"}` : "Spike";
}

export function problemAmount(row) {
  if (row.delta_tokens != null) return `+${row.delta_tokens.toLocaleString()} tokens`;
  if (row.wasted_tokens != null) return `${row.wasted_tokens.toLocaleString()} repeated tokens`;
  if (row.approx_tokens != null) return `about ${row.approx_tokens.toLocaleString()} tokens`;
  return row.max_repeat ? `×${row.max_repeat} in a row` : "";
}
