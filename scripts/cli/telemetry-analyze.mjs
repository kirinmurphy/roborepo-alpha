// Pure entry point for the report: filter, normalize, analyze, add conditions.
import { createHash } from "node:crypto";
import { buildConditionsReport } from "./telemetry-conditions.mjs";
import { normalizeObservations, canonicalFlowRows } from "./telemetry-observations.mjs";
import { applyCohortFilter, normalizeCohortFilter } from "./telemetry-cohort.mjs";
import { analyzeRows } from "./telemetry-analysis/rows.mjs";
import { withCounterDeltas } from "./telemetry-analysis/counters.mjs";
import { attachActionStatus } from "./telemetry-insights.mjs";
import { buildSetups, describeChanges } from "./telemetry-setups.mjs";
import { sinceLastAudit } from "./telemetry-audit-window.mjs";

export { spikeCause } from "./telemetry-analysis/spikes.mjs";

// cohortFilter scopes every panel. markerId selects a markers entry for compareMetric (tokens.total
// by default).
export function analyzeTelemetry(events, options = {}) {
  const { cohortFilter = null, markers = [] } = options;
  const normalizedFilter = cohortFilter ? normalizeCohortFilter(cohortFilter) : null;
  const scopedEvents = normalizedFilter ? applyCohortFilter(events, normalizedFilter, { markers }) : events;
  const observations = normalizeObservations(scopedEvents);
  // One representative row per operation, so mirrored captures never double-count. Deltas are
  // recomputed before the filter: a kept capture must not absorb the usage of those filtered out.
  const operations = withCounterDeltas(canonicalFlowRows(normalizedFilter ? normalizeObservations(events) : observations), events);
  const rows = normalizedFilter ? applyCohortFilter(operations, normalizedFilter, { markers }) : operations;
  const report = analyzeRows(rows, scopedEvents, events, normalizedFilter, options);
  report.conditions = buildConditionsReport(scopedEvents, report, options, observations, events);
  attachActionStatus(report);
  report.setups = buildSetups(observations.sessions, options.snapshots ?? [], report);
  report.changes = describeChanges(report.conditions.changes, observations.sessions, report.setups.changes);
  report.since_last_audit = sinceLastAudit(rows, markers);
  for (const [key, kind] of [["spikes", "spike"], ["loops", "loop"], ["read_warnings", "read-warning"]]) {
    for (const finding of report[key]) finding.condition_context = report.conditions.ledger.find((row) => row.kind === kind && row.session_id === finding.session_id && row.harness === finding.harness)?.context ?? null;
  }
  report.version += ":" + createHash("sha256").update(JSON.stringify(report.conditions)).digest("hex").slice(0, 16);
  return report;
}
