import { hasRateLimitsCapability } from "./captures.mjs";
// One capture traversal supplies rankings, timeline, and provider limits. Usage windows are local estimates.
// The timeline is each capture's corrected delta, which the checks read to prove every total built on it.
export function indexCaptures(captures, repositoryNameOf) {
  const index = {
    latestTs: captures[0]?.ts ?? new Date().toISOString(),
    latestCodexRateLimits: null,
    latestCodexRateLimitsTs: null,
    timeline: [],
    topRepos: new Map(),
    topTools: new Map(),
    topMcp: new Map(),
    topEvents: new Map(),
  };
  for (const event of captures) {
    if (event.ts > index.latestTs) index.latestTs = event.ts;
    // Captures arrive in canonical (content) order, not time order, so keep the newest by timestamp.
    if (hasRateLimitsCapability(event.harness) && event.details?.codex_rate_limits
      && (index.latestCodexRateLimitsTs == null || String(event.ts) >= index.latestCodexRateLimitsTs)) {
      index.latestCodexRateLimits = event.details.codex_rate_limits;
      index.latestCodexRateLimitsTs = String(event.ts);
    }
    countTop(index.topRepos, repositoryNameOf(event), event.delta_tokens || 0);
    countTop(index.topTools, event.tool?.name ?? event.event ?? "unknown", event.delta_tokens || 0);
    if (event.tool?.is_mcp) countTop(index.topMcp, event.tool?.mcp_server ?? "unknown", event.delta_tokens || 0);
    countTop(index.topEvents, event.event ?? "unknown", event.delta_tokens || 0);
    index.timeline.push({
      ts: event.ts,
      total: event.tokens?.total ?? 0,
      delta: event.delta_tokens ?? 0,
      parts: event.delta_parts ?? null,
      calls: event.delta_calls ?? null,
      session_id: event.session_id ?? null,
    });
  }
  index.timeline.sort((a, b) => a.ts.localeCompare(b.ts));
  return index;
}

export function rankedTop(counts) {
  return [...counts.values()].sort((a, b) => b.tokens - a.tokens || b.captures - a.captures);
}

export function usageWindows(captures, now = captures[0]?.ts ?? new Date().toISOString()) {
  const nowMs = Date.parse(now);
  const sumSince = (windowMs) =>
    captures.reduce((sum, event) => (nowMs - Date.parse(event.ts) <= windowMs ? sum + (event.delta_tokens ?? 0) : sum), 0);
  return {
    as_of: now,
    estimate: true,
    five_hour: sumSince(5 * 60 * 60 * 1000),
    seven_day: sumSince(7 * 24 * 60 * 60 * 1000),
  };
}

function countTop(counts, key, tokens) {
  const current = counts.get(key) ?? { key, captures: 0, tokens: 0 };
  current.captures += 1;
  current.tokens += tokens;
  counts.set(key, current);
}
