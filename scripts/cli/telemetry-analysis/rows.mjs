import { resultGroupOf } from "./results.mjs";
import { createWasteLedger } from "../telemetry-waste.mjs";
import { isFullSuite, repeatedFailingFullSuiteRuns } from "../telemetry-metrics.mjs";
import { deriveInsights } from "../telemetry-insights.mjs";
import { hasTokens, sessionKeyOf } from "./captures.mjs";
import { indexCaptures, rankedTop, usageWindows } from "./capture-index.mjs";
import { rollupSessions, computeCumulativeConcern, tokenComposition, startupContextSummary } from "./sessions.mjs";
import { deltaSpikeThreshold, spikeRow, rollupCauses, compareSpikeVsNormal, spikeAnatomy } from "./spikes.mjs";
import { toolCost, groupCost } from "./costs.mjs";
import { regression } from "./regression.mjs";
import { detectLoops } from "./loops.mjs";
import { captureStake } from "./pricing.mjs";
import { dataQualityWarnings, unpricedModelWarnings } from "./data-quality.mjs";
import { readWarnings } from "./read-warnings.mjs";
import { testingEfficiencySummary } from "./testing.mjs";
// Assemble the report from focused production calculations; raw evidence stays with the caller.
// `rows` carry deltas already recomputed by withCounterDeltas, never the stored ones.
// `repositoryNameOf` gives the repository name to show for one event.
export function analyzeRows(rows, scopedEvents, repositoryNameOf) {
  const captures = rows.filter(hasTokens);
  const groupOf = resultGroupOf(rows);
  const captureIndex = indexCaptures(captures, repositoryNameOf);
  const sessions = rollupSessions(captures, repositoryNameOf);
  const spikeThreshold = deltaSpikeThreshold(captures);
  const spikeCaptures = captures.filter((event) => (event.delta_tokens || 0) >= spikeThreshold && spikeThreshold > 0);
  // Findings nominate turns; summarize only after loops and reads have contributed.
  const wasteLedger = createWasteLedger();
  const repeatedFailures = repeatedFailingFullSuiteRuns(captures);
  for (const event of spikeCaptures) {
    const excess = event.delta_tokens - spikeThreshold;
    wasteLedger.add(event, "spikes", excess, captureStake(event, excess / event.delta_tokens));
  }
  for (const event of captures) {
    if (isFullSuite(event) && event.intervening?.edit_since_last_test === false) wasteLedger.add(event, "testing", event.delta_tokens || 0, captureStake(event));
    if (repeatedFailures.has(event)) wasteLedger.add(event, "failing_reruns", event.delta_tokens || 0, captureStake(event));
  }
  const spikeCountBySess = new Map();
  for (const event of spikeCaptures) {
    const id = sessionKeyOf(event);
    spikeCountBySess.set(id, (spikeCountBySess.get(id) || 0) + 1);
  }
  const bestSpikeBySess = new Map();
  for (const event of spikeCaptures) {
    const id = sessionKeyOf(event);
    if (!bestSpikeBySess.has(id) || (event.delta_tokens || 0) > (bestSpikeBySess.get(id)?.delta_tokens ?? 0)) {
      bestSpikeBySess.set(id, event);
    }
  }
  const report = {
    event_count: scopedEvents.length,
    capture_count: captures.length,
    sessions,
    composition: tokenComposition(captures, sessions, captureIndex.latestTs),
    startup_context: startupContextSummary(sessions),
    spike_threshold: spikeThreshold,
    spikes: [...bestSpikeBySess.values()]
      .map((event) => ({ ...spikeRow(event, repositoryNameOf), spike_count: spikeCountBySess.get(sessionKeyOf(event)) || 1 }))
      .sort((a, b) => b.delta_tokens - a.delta_tokens),
    cumulative_concern: computeCumulativeConcern(sessions),
    top_repos: rankedTop(captureIndex.topRepos),
    top_tools: rankedTop(captureIndex.topTools),
    top_mcp: rankedTop(captureIndex.topMcp),
    top_events: rankedTop(captureIndex.topEvents),
    comparison: compareSpikeVsNormal(captures, spikeThreshold),
    spike_causes: rollupCauses(spikeCaptures, repositoryNameOf),
    usage_windows: usageWindows(captures, captureIndex.latestTs),
    codex_provider_rate_limits: captureIndex.latestCodexRateLimits,
    timeline: captureIndex.timeline,
    tool_cost: toolCost(captures, groupOf),
    group_cost: groupCost(captures, groupOf),
    spike_anatomy: spikeAnatomy(captures, spikeCaptures, groupOf),
    regression: regression(captures, groupOf),
    loops: detectLoops(captures, wasteLedger, repositoryNameOf),
    data_quality_warnings: [...dataQualityWarnings(scopedEvents), ...unpricedModelWarnings(captures)],
    read_warnings: readWarnings(rows, wasteLedger, repositoryNameOf),
    testing_efficiency: testingEfficiencySummary(captures),
    action_evidence: actionEvidence(captures, repeatedFailures),
    waste: null,
  };
  report.waste = wasteLedger.summarize();
  report.insights = deriveInsights(report);
  return report;
}

// A failing full-suite run that follows an earlier failing one in the same session: the only
// kind of run that can repeat an unchanged failure.
function failingFullSuiteReruns(captures) {
  const failedBefore = new Set();
  let reruns = 0;
  for (const event of [...captures].sort((a, b) => String(a.ts).localeCompare(String(b.ts)))) {
    if (!isFullSuite(event) || event.operation?.exit_status !== "fail") continue;
    const key = sessionKeyOf(event);
    if (failedBefore.has(key)) reruns += 1;
    failedBefore.add(key);
  }
  return reruns;
}

// What the action rules need to know they had data, beyond the report's own rows: a rule with
// nothing to read is "not measured", never a zero.
function actionEvidence(captures, repeatedFailures) {
  return {
    tool_calls: captures.filter((event) => event.tool?.name).length,
    sized_results: captures.filter((event) => typeof event.last_result?.chars === "number").length,
    full_suite_runs: captures.filter(isFullSuite).length,
    failing_full_suite_reruns: failingFullSuiteReruns(captures),
    unchanged_failing_full_suite_runs: repeatedFailures.size,
  };
}
