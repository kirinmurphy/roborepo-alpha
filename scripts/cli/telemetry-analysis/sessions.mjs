import { sessionKeyOf } from "./captures.mjs";
import { PLACEHOLDER_MODEL } from "../../harnesses/transcript-parse.mjs";
import { counterGrowth, spoolOrder } from "./counters.mjs";
import { addPriced, cacheReadPrice, emptyPriced, newTextPrice, priceCapture, pricedModel, priceUsage } from "./pricing.mjs";
import { LONG_SESSION_COUNT, STARTUP_MAX_MODEL_CALLS } from "./policy.mjs";
// One row per session, and the token composition and startup figures built from them. A caller that
// needs only the figures leaves out repositoryNameOf, and the rows then name no repository.
export function rollupSessions(captures, repositoryNameOf = () => null) {
  const bySession = new Map();
  for (const event of captures) {
    const id = sessionKeyOf(event);
    const current = bySession.get(id) ?? {
      session_id: event.session_id || "unknown",
      repo: repositoryNameOf(event),
      harness: event.harness,
      models: new Set(),
      branch: event.repo?.branch ?? null,
      captures: 0,
      counterStates: new Map(),
    };
    // The branch can change mid-session (checkout); keep the most recent non-null.
    if (event.repo?.branch) current.branch = event.repo.branch;
    if (event.session?.model && event.session.model !== PLACEHOLDER_MODEL) current.models.add(event.session.model);
    trackCounter(current.counterStates, event);
    current.captures += 1;
    bySession.set(id, current);
  }
  return [...bySession.values()]
    .map(({ counterStates, models, ...session }) => ({
      ...session,
      // The one model its captures name, or none when they name several: such a session belongs
      // to no single model. Captures that name no model do not count against it.
      model: models.size === 1 ? [...models][0] : null,
      ...counterTotals([...counterStates.values()]),
    }))
    .sort((a, b) => b.total_tokens - a.total_tokens);
}

// Where the tokens went: the split between fresh input, cache writes, cache reads and output, for
// everything in the report and for the trailing week, with the cost of each, plus the cost of all
// sessions and how concentrated usage is in the largest ones. The split adds up each capture's own growth rather than reading running totals,
// which also hold the usage of captures a filter or time window left out.
export function tokenComposition(captures, sessions, latestTs) {
  const latest = Date.parse(latestTs);
  const all = emptySplit(), week = emptySplit();
  for (const event of captures) {
    const priced = priceCapture(event);
    addToSplit(all, event.delta_usage, priced);
    if (latest - Date.parse(event.ts) <= WEEK_MS) addToSplit(week, event.delta_usage, priced);
  }
  return {
    all: summarizeSplit(all), week: summarizeSplit(week),
    session_cost: Math.round(sessions.reduce((sum, session) => sum + session.cost, 0)),
    concentration: sessionConcentration(sessions),
  };
}

const emptySplit = () => ({ usage: emptyUsage(), priced: emptyPriced() });

function addToSplit(split, usage, priced) {
  addUsage(split.usage, usage);
  addPriced(split.priced, priced);
}

function summarizeSplit({ usage, priced }) {
  return {
    ...withTotal(usage),
    cost: Object.fromEntries(Object.entries(priced.cost).map(([kind, cost]) => [kind, Math.round(cost)])),
    unpriced_tokens: priced.unpriced_tokens,
    assumed_write_tokens: Math.round(priced.assumed_write_tokens),
  };
}

const WEEK_MS = 7 * 86400000;
// `unattributed`: growth in a provider's total that none of the other kinds account for.
const USAGE_KINDS = ["input", "cache_creation", "cache_read", "output", "unattributed"];
const emptyUsage = () => Object.fromEntries(USAGE_KINDS.map((kind) => [kind, 0]));
const withTotal = ({ unattributed, ...usage }) => ({
  ...usage,
  ...(unattributed ? { unattributed } : {}),
  total: USAGE_KINDS.reduce((sum, kind) => sum + (kind === "unattributed" ? unattributed : usage[kind]), 0),
});
function addUsage(target, usage) {
  for (const kind of USAGE_KINDS) target[kind] += usage?.[kind] ?? 0;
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
    slot, session_counters: event.counter_count ?? 1, peak: null, tool_calls: 0, mcp_calls: 0, model_calls: null,
    labelled: true, startup: null, startup_ts: null, captures: [],
  };
  state.captures.push(event);
  if (!state.peak || (event.tokens?.total ?? 0) >= (state.peak.tokens?.total ?? 0)) state.peak = event;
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

// The cost of the usage behind a counter's highest total: its captures in time order, the first
// priced on its full split and each later one on what it added, each by its own model. The total also
// holds the usage of captures a filter dropped before the last kept one, so those are priced too, except
// one above that total: the counter restarted lower after it, and the total does not reach it.
function priceCounter({ captures, peak }) {
  const priced = emptyPriced();
  const unpricedModels = new Set();
  let previous = null;
  for (const event of withEarlier(captures).filter(({ tokens }) => tokens?.total > 0 && tokens.total <= (peak.tokens?.total ?? 0)).sort(spoolOrder)) {
    if (previous && event.tokens.total <= previous.total) continue;
    const { usage, cacheWrites } = counterGrowth(event.tokens, previous);
    const added = priceUsage(usage, cacheWrites, pricedModel(event));
    if (added.unpriced_tokens > 0 && added.unpriced_model) unpricedModels.add(added.unpriced_model);
    addPriced(priced, added);
    previous = event.tokens;
  }
  return { priced, unpricedModels };
}

function withEarlier(captures) {
  const all = new Set(captures);
  for (const capture of captures) {
    for (let earlier = capture.previous_in_counter; earlier && !all.has(earlier); earlier = earlier.previous_in_counter) all.add(earlier);
  }
  return [...all];
}

// A session's cost and how far it can be used. `complete`: nothing is unpriced or assumed.
// `assumed`: some cache writes have an unknown lifetime. `unpriced`: some usage has no price, so the
// cost covers only a part, and a figure per tool call would make the session look cheap.
function sessionCost(states) {
  const priced = emptyPriced();
  const unpricedModels = new Set();
  for (const counter of states.map(priceCounter)) {
    addPriced(priced, counter.priced);
    for (const model of counter.unpricedModels) unpricedModels.add(model);
  }
  return {
    priced,
    fields: {
      cost: priced.cost.total,
      cost_state: priced.unpriced_tokens > 0 ? "unpriced" : priced.assumed_write_tokens > 0 ? "assumed" : "complete",
      unpriced_tokens: priced.unpriced_tokens,
      unpriced_models: [...unpricedModels],
    },
  };
}

// The startup block is written once and re-read on every later model call. It is priced by the
// first capture's model, at the session's average price for new text. Null when that is unknown. The
// session's own cost bounds it: a block an earlier session already cached was partly paid for as a reread,
// and later calls can run on a cheaper or unpriced model.
function startupCost(first, modelCalls, priced) {
  if (!(first?.startup > 0) || !(modelCalls > 0)) return { startup_model: null, startup_cost: null };
  const model = pricedModel(withEarlier(first.captures).sort(spoolOrder)[0]);
  const write = newTextPrice(priced, model);
  if (write == null) return { startup_model: model, startup_cost: null };
  const cost = first.startup * (write + cacheReadPrice(model) * (modelCalls - 1));
  return { startup_model: model, startup_cost: Math.min(cost, priced.cost.total) };
}

function counterTotals(states) {
  const sum = (pick) => states.reduce((total, state) => total + pick(state), 0);
  const part = (name) => sum((state) => state.peak?.tokens?.[name] ?? 0);
  const total = sum((state) => state.peak?.tokens?.total ?? 0);
  const toolCalls = sum((state) => state.tool_calls);
  // Tool-call counts written before counters were kept apart were rebuilt at every switch between
  // them, so a session with several counters is trusted only when every capture names its counter.
  const countsTrusted = states.every((state) => state.labelled || state.session_counters === 1);
  // The session's own startup is its first counter's; a subagent starts later with its own context.
  // When a filter leaves that counter out, the startup is unknown.
  const first = states.find((state) => state.slot === 0);
  const modelCalls = states.every((state) => state.model_calls != null) ? sum((state) => state.model_calls) : null;
  const { priced, fields } = sessionCost(states);
  return {
    total_tokens: total,
    ...fields,
    token_parts: { input: part("input"), cache_creation: part("cache_creation"), cache_read: part("cache_read"), output: part("output") },
    tool_calls: toolCalls,
    mcp_calls: sum((state) => state.mcp_calls),
    counters: states.length,
    tokens_per_tool_call: countsTrusted && toolCalls > 0 ? Math.round(total / toolCalls) : null,
    // Null as well when some of the usage has no price.
    cost_per_tool_call: countsTrusted && toolCalls > 0 && fields.cost_state !== "unpriced" ? fields.cost / toolCalls : null,
    startup_context: first?.startup ?? null,
    ...startupCost(first, modelCalls, priced),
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
