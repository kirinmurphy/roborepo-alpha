// Pure entry point for the report: filter, normalize, analyze, add conditions.
import { buildConditionsReport } from "./telemetry-conditions.mjs";
import { normalizeObservations, canonicalFlowRows } from "./telemetry-observations.mjs";
import { applyCohortFilter, normalizeCohortFilter } from "./telemetry-cohort.mjs";
import { analyzeRows } from "./telemetry-analysis/rows.mjs";
import { withCounterDeltas } from "./telemetry-analysis/counters.mjs";
import { repositoryNames } from "./telemetry-repository.mjs";
import { attachActionStatus } from "./telemetry-insights.mjs";
import { buildSetups, describeChanges } from "./telemetry-setups.mjs";
import { sinceLastAudit } from "./telemetry-audit-window.mjs";
import { sessionSkillUse } from "./telemetry-skill-use.mjs";

export { spikeCause } from "./telemetry-analysis/spikes.mjs";

// cohortFilter scopes every part of the report. repositoryNameOf names an event's repository: a
// caller that read the registry passes one built from it, otherwise the events alone decide.
export function analyzeTelemetry(events, options = {}) {
  const { cohortFilter = null, markers = [], repositoryNameOf = repositoryNames(events) } = options;
  const normalizedFilter = cohortFilter ? normalizeCohortFilter(cohortFilter) : null;
  const scopedEvents = normalizedFilter ? applyCohortFilter(events, normalizedFilter, { markers }) : events;
  const observations = normalizeObservations(scopedEvents);
  // One representative row per operation, so mirrored captures never double-count. Deltas are
  // recomputed before the filter: a kept capture must not absorb the usage of those filtered out.
  const operations = withCounterDeltas(canonicalFlowRows(normalizedFilter ? normalizeObservations(events) : observations), events);
  const rows = normalizedFilter ? applyCohortFilter(operations, normalizedFilter, { markers }) : operations;
  const report = analyzeRows(rows, scopedEvents, repositoryNameOf);
  const useOf = sessionSkillUse(events);
  report.conditions = buildConditionsReport(scopedEvents, report, options, observations, events, useOf);
  attachActionStatus(report);
  report.setups = buildSetups(observations.sessions, options.snapshots ?? [], report);
  report.changes = describeChanges(report.conditions.changes, observations.sessions, report.setups.changes, useOf);
  report.since_last_audit = sinceLastAudit(rows, markers);
  return report;
}
