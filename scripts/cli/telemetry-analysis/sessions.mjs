import { hasHarnessProvider, getHarnessProvider } from "../../harnesses/registry.mjs";
import { sessionKeyOf, minStr, maxStr } from "./captures.mjs";
import { LONG_SESSION_COUNT, STARTUP_MAX_MODEL_CALLS } from "./policy.mjs";
// Session identity, activity summaries, and context shared by every finding.
export function rollupSessions(captures) {
  const bySession = new Map();
  for (const event of captures) {
    const id = sessionKeyOf(event);
    const current = bySession.get(id) ?? {
      session_id: event.session_id || "unknown",
      repo: event.repo?.label ?? "unknown",
      harness: event.harness,
      models: new Set(),
      branch: event.repo?.branch ?? null,
      sha: event.repo?.sha ?? null,
      first_ts: event.ts,
      last_ts: event.ts,
      captures: 0,
      // Human-readable identity: the session's opening prompt (preview), plus a tool-use tally and
      // the file types touched, so a session reads as "what it was about" not just a UUID.
      title: null,
      title_ts: null,
      tool_counts: {},
      ext_counts: {},
      counterStates: new Map(),
      tokens_overstated: false,
    };
    current.first_ts = minStr(current.first_ts, event.ts);
    current.last_ts = maxStr(current.last_ts, event.ts);
    // Branch/sha can change mid-session (checkout); keep the most recent non-null.
    if (event.repo?.branch) current.branch = event.repo.branch;
    if (event.repo?.sha) current.sha = event.repo.sha;
    if (event.session?.model && event.session.model !== PLACEHOLDER_MODEL) current.models.add(event.session.model);
    trackCounter(current.counterStates, event);
    if (countedEveryEntry(event)) current.tokens_overstated = true;
    current.captures += 1;
    // Title = the earliest prompt preview seen for the session (the opening ask).
    const preview = event.prompt?.preview ?? null;
    if (preview && (current.title_ts == null || event.ts < current.title_ts)) {
      current.title = preview;
      current.title_ts = event.ts;
    }
    // Activity tallies, keyed off PostToolUse so each tool call counts once.
    if (event.event === "PostToolUse" && event.tool?.name) {
      const t = event.tool.mcp_tool || event.tool.name;
      current.tool_counts[t] = (current.tool_counts[t] || 0) + 1;
      if (event.tool.file_ext) current.ext_counts[event.tool.file_ext] = (current.ext_counts[event.tool.file_ext] || 0) + 1;
    }
    bySession.set(id, current);
  }
  return [...bySession.values()]
    .map(({ counterStates, models, ...session }) => ({
      ...session,
      // The one model its captures name, or none when they name several: such a session belongs
      // to no single model. Captures that name no model do not count against it.
      model: models.size === 1 ? [...models][0] : null,
      ...counterTotals([...counterStates.values()]),
      // A one-line activity summary derived from the tallies.
      activity: activitySummary(session.tool_counts, session.ext_counts),
    }))
    .sort((a, b) => b.total_tokens - a.total_tokens);
}

// The harness writes this in place of a model on messages it generates itself, such as an error
// notice; it is not a model the session ran on.
const PLACEHOLDER_MODEL = "<synthetic>";

// Whether a capture's stored total is known to run high. The harness's provider answers, since
// only it knows how its transcripts were once parsed; a harness without the method is never marked.
function countedEveryEntry(event) {
  if (!hasHarnessProvider(event.harness)) return false;
  return getHarnessProvider(event.harness).adapters.transcripts?.overstatedTotal?.(event) === true;
}

// The sessions whose totals are overstated, which harnesses they belong to, and how many tokens they
// report, so the page can say how much of a figure rests on them.
export function overstatedSummary(sessions) {
  const overstated = sessions.filter((session) => session.tokens_overstated);
  return {
    sessions: overstated.length,
    tokens: overstated.reduce((sum, session) => sum + session.total_tokens, 0),
    harnesses: [...new Set(overstated.map((session) => session.harness))].sort(),
  };
}

// Where the tokens went: the split between fresh input, cache writes, cache reads and output, for
// everything in the report and for the trailing week, plus how concentrated usage is in the
// largest sessions. Totals are sums of the four parts, so the parts always add up.
export function tokenComposition(captures, sessions, latestTs) {
  const weekStart = latestTs ? new Date(Date.parse(latestTs) - WEEK_MS).toISOString() : null;
  const all = emptyParts();
  const beforeWeek = emptyParts();
  for (const peaks of counterPeaks(captures, weekStart).values()) {
    addParts(all, peaks.latest);
    addParts(beforeWeek, peaks.beforeCutoff);
  }
  const week = emptyParts();
  for (const name of PART_NAMES) week[name] = Math.max(0, all[name] - beforeWeek[name]);
  return { all: withTotal(all), week: withTotal(week), concentration: sessionConcentration(sessions) };
}

const WEEK_MS = 7 * 86400000;
const PART_NAMES = ["input", "cache_creation", "cache_read", "output"];
const emptyParts = () => Object.fromEntries(PART_NAMES.map((name) => [name, 0]));
const withTotal = (parts) => ({ ...parts, total: PART_NAMES.reduce((sum, name) => sum + parts[name], 0) });
function addParts(target, capture) {
  if (!capture) return;
  for (const name of PART_NAMES) target[name] += capture.tokens?.[name] ?? 0;
}

// Per counter: the capture holding its highest total, and the one holding its highest total
// before the cutoff. Totals are cumulative, so the difference between the two is what the counter
// spent since the cutoff.
function counterPeaks(captures, cutoff) {
  const peaks = new Map();
  for (const event of captures) {
    const key = `${sessionKeyOf(event)}\0${event.counter_slot ?? 0}`;
    const current = peaks.get(key) ?? { latest: null, beforeCutoff: null };
    const total = event.tokens?.total ?? 0;
    if (!current.latest || total >= current.latest.tokens.total) current.latest = event;
    if (cutoff && event.ts < cutoff && (!current.beforeCutoff || total >= current.beforeCutoff.tokens.total)) current.beforeCutoff = event;
    peaks.set(key, current);
  }
  return peaks;
}

function sessionConcentration(sessions) {
  const totals = sessions.map((session) => session.total_tokens).filter((total) => total > 0).sort((a, b) => b - a);
  const all = totals.reduce((sum, total) => sum + total, 0);
  const largest = totals.slice(0, LONG_SESSION_COUNT);
  const largestTokens = largest.reduce((sum, total) => sum + total, 0);
  const medianTotal = median(totals);
  return {
    sessions: totals.length,
    largest_count: largest.length,
    largest_tokens: largestTokens,
    largest_share: all > 0 ? largestTokens / all : 0,
    median_session_tokens: medianTotal,
    // What the largest sessions spent beyond a typical session's total.
    excess_over_median: largest.reduce((sum, total) => sum + Math.max(0, total - medianTotal), 0),
  };
}

// Startup context across sessions: only sessions that measured it enter the median.
export function startupContextSummary(sessions) {
  const measured = sessions.map((session) => session.startup_context).filter((value) => value > 0);
  return { median: measured.length ? median(measured) : null, measured_sessions: measured.length, unknown_sessions: sessions.length - measured.length };
}

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
}

// What one running total contributed: its peak capture carries the counter's final token split,
// and the call counts are cumulative, so their highest value is the counter's count.
function trackCounter(states, event) {
  const slot = event.counter_slot ?? 0;
  const state = states.get(slot) ?? {
    peak: null, first_ts: event.ts, tool_calls: 0, mcp_calls: 0, model_calls: null,
    labelled: true, startup: null, startup_ts: null,
  };
  if (!state.peak || (event.tokens?.total ?? 0) >= (state.peak.tokens?.total ?? 0)) state.peak = event;
  state.first_ts = minStr(state.first_ts, event.ts);
  state.tool_calls = Math.max(state.tool_calls, event.session?.tool_calls ?? 0);
  state.mcp_calls = Math.max(state.mcp_calls, event.session?.mcp_calls ?? 0);
  if (Number.isFinite(event.session?.model_calls)) state.model_calls = Math.max(state.model_calls ?? 0, event.session.model_calls);
  if (event.counter == null) state.labelled = false;
  // Startup context is the earliest non-zero context size the counter reported, and only one
  // captured near the start: a counter first seen mid-session (captured before context size was
  // recorded, or with its early captures trimmed) has no startup figure.
  const context = event.session?.context_tokens;
  const nearStart = event.session?.model_calls >= 1 && event.session.model_calls <= STARTUP_MAX_MODEL_CALLS;
  if (context > 0 && nearStart && (state.startup_ts == null || event.ts < state.startup_ts)) {
    state.startup = context;
    state.startup_ts = event.ts;
  }
  states.set(slot, state);
}

function counterTotals(states) {
  const sum = (pick) => states.reduce((total, state) => total + pick(state), 0);
  const part = (name) => sum((state) => state.peak?.tokens?.[name] ?? 0);
  const total = sum((state) => state.peak?.tokens?.total ?? 0);
  const toolCalls = sum((state) => state.tool_calls);
  // Tool-call counts written before counters were kept apart were rebuilt at every switch between
  // them, so a session with several counters is trusted only when every capture names its counter.
  const countsTrusted = states.length === 1 || states.every((state) => state.labelled);
  // The session's own startup is its first counter's; a subagent starts later with its own context.
  const first = states.reduce((earliest, state) => (!earliest || state.first_ts < earliest.first_ts ? state : earliest), null);
  const modelCalls = states.every((state) => state.model_calls != null) ? sum((state) => state.model_calls) : null;
  return {
    total_tokens: total,
    token_parts: { input: part("input"), cache_creation: part("cache_creation"), cache_read: part("cache_read"), output: part("output") },
    tool_calls: toolCalls,
    mcp_calls: sum((state) => state.mcp_calls),
    counters: states.length,
    tokens_per_tool_call: countsTrusted && toolCalls > 0 ? Math.round(total / toolCalls) : null,
    startup_context: first?.startup ?? null,
    model_calls: modelCalls,
  };
}

export function computeCumulativeConcern(sessions) {
  if (!sessions.length) return 20_000_000;
  const totals = sessions.map((s) => s.total_tokens).filter((t) => t > 0).sort((a, b) => a - b);
  if (!totals.length) return 20_000_000;
  const p90 = totals[Math.floor(totals.length * 0.9)] ?? totals[totals.length - 1];
  return Math.max(10_000_000, Math.round(p90 * 2));
}

export function sessionContext(event, sessionsById) {
  const s = sessionsById?.get(sessionKeyOf(event));
  if (!s) return null;
  return { title: s.title ?? null, activity: s.activity ?? null, repo: s.repo, branch: s.branch ?? null, harness: s.harness ?? null };
}

function activitySummary(toolCounts, extCounts) {
  const tools = Object.entries(toolCounts).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, n]) => n + " " + k);
  const exts = Object.entries(extCounts).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k]) => "." + k);
  const parts = [];
  if (tools.length) parts.push(tools.join(" · "));
  if (exts.length) parts.push("mostly " + exts.join(", "));
  return parts.join(" · ") || null;
}
