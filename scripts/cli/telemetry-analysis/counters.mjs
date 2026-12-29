import { hasTokens, sessionKeyOf } from "./captures.mjs";

// A session's captures can report more than one running token total: every transcript that
// reports under the session id keeps its own (a parent agent and each subagent it starts).
// Subtracting across two of them reads the gap between the totals as usage, so each capture is
// first assigned to the counter it continues, and its delta is taken within that counter.

// Returns the rows in their original order. Token-bearing rows are copies whose delta_tokens is
// recomputed and whose `counter_slot` numbers the counter within the session, in order of first
// capture in the evidence (or, when some capture names no counter, of first appearance among the
// rows); `counter_count` is how many the session has, also once a filter drops some. Each copy
// also carries the same delta split by usage kind (`delta_usage`) and as re-read context, new
// context and output (`delta_parts`), and `delta_calls`, the model calls behind it when the
// capture counts them. Input rows are never modified: the spool store hands the same
// objects to every report.
//
// `captures` is the evidence the rows were picked from. The rows hold one capture per operation, so
// the capture that first saw a counter's usage, often the one before a tool ran, may not be a row.
export function withCounterDeltas(rows, captures) {
  const { startingTotals, labelOrder } = labelledEvidence(captures);
  const bySession = new Map();
  rows.forEach((row, index) => {
    if (!hasTokens(row)) return;
    const key = sessionKeyOf(row);
    if (!bySession.has(key)) bySession.set(key, []);
    bySession.get(key).push(index);
  });
  const result = rows.slice();
  for (const [key, indexes] of bySession) {
    indexes.sort((a, b) => spoolOrder(rows[a], rows[b]) || a - b);
    // The rows keep one capture per operation, usually the one after the tool ran, so a subagent
    // that finishes inside its parent's first tool call would otherwise take the first slot.
    const counters = (labelOrder.get(key) ?? []).map((label) => ({ label, last: null }));
    indexes.forEach((index, position) => {
      const row = rows[index];
      const total = row.tokens.total;
      const slot = counterFor(counters, row.counter ?? null, total);
      const counter = counters[slot];
      const opensCounter = counter.last == null;
      // A counter's first capture here may not be its first ever: the spool drops its oldest
      // lines when it is full, and a report can cover a time window. The delta stored at capture
      // time was measured against the capture before it, so it gives the total the counter started
      // from. It is trusted for a labelled counter, whose stored deltas were taken within its own
      // transcript, and for the session's first row; an unlabelled row that opens a later counter
      // stored a delta across counters.
      const startingTotal = row.counter != null ? startingTotals.get(labelledKey(row)) ?? 0
        : position === 0 ? totalBefore(row) : 0;
      const delta = Math.max(0, total - (opensCounter ? startingTotal : counter.last));
      const usage = splitDelta(row.tokens, counter.lastTokens, delta);
      const calls = row.session?.model_calls;
      // A counter's first capture has a call count to measure from only when its delta is its
      // whole total, that is, when the transcript starts here.
      const deltaCalls = !Number.isFinite(calls) ? null
        : counter.lastCalls != null ? Math.max(0, calls - counter.lastCalls)
          : delta >= total ? calls : null;
      counter.last = total;
      counter.lastTokens = row.tokens;
      if (Number.isFinite(calls)) counter.lastCalls = calls;
      result[index] = copyWithDelta(row, delta, slot, usage, deltaCalls);
    });
    for (const index of indexes) Object.defineProperty(result[index], "counter_count", { value: counters.length, enumerable: false });
  }
  return result;
}

const labelledKey = (row) => JSON.stringify([sessionKeyOf(row), row.counter]);

// The running total just before a capture, or 0 when it stored no delta.
function totalBefore(capture) {
  return Number.isFinite(capture.delta_tokens) ? Math.max(0, capture.tokens.total - Math.max(0, capture.delta_tokens)) : 0;
}

// Per labelled counter, the total that stood before its earliest capture; and per session whose
// every capture names its counter, those counters in order of earliest capture. A session with an
// unlabelled capture gets no order, so a label can still adopt the unlabelled counter it continues.
// Only captures normalization accepts (schema 3) count as evidence.
function labelledEvidence(captures) {
  const earliest = new Map();
  const unlabelledSessions = new Set();
  for (const capture of captures) {
    if (capture?.schema !== 3 || !hasTokens(capture)) continue;
    if (capture.counter == null) {
      unlabelledSessions.add(sessionKeyOf(capture));
      continue;
    }
    const key = labelledKey(capture);
    if (!earliest.has(key) || spoolOrder(capture, earliest.get(key)) < 0) earliest.set(key, capture);
  }
  const startingTotals = new Map();
  const labelOrder = new Map();
  for (const [key, capture] of [...earliest].sort(([, a], [, b]) => spoolOrder(a, b))) {
    startingTotals.set(key, totalBefore(capture));
    const session = sessionKeyOf(capture);
    if (unlabelledSessions.has(session)) continue;
    if (!labelOrder.has(session)) labelOrder.set(session, []);
    labelOrder.get(session).push(capture.counter);
  }
  return { startingTotals, labelOrder };
}

// Captures written before counters were labelled carry no `counter`, so their totals place them:
// a capture continues the counter whose last total is the largest one not above its own. A label
// seen before wins outright. A new label adopts the unlabelled counter it continues, which keeps
// one transcript captured before and after labelling as one counter.
function counterFor(counters, label, total) {
  if (label != null) {
    const known = counters.findIndex((counter) => counter.label === label);
    if (known !== -1) return known;
  }
  let fit = -1;
  counters.forEach((counter, slot) => {
    if (label != null && counter.label != null) return;
    if (counter.last > total) return;
    if (fit === -1 || counter.last > counters[fit].last) fit = slot;
  });
  if (fit === -1) {
    counters.push({ label, last: null });
    return counters.length - 1;
  }
  if (label != null) counters[fit].label = label;
  return fit;
}

// Captures are appended as they happen, so a timestamp tie is settled by position in the spool.
function spoolOrder(a, b) {
  return String(a.ts).localeCompare(String(b.ts))
    || String(a.spool_provenance?.source ?? "").localeCompare(String(b.spool_provenance?.source ?? ""))
    || (a.spool_provenance?.sequence ?? 0) - (b.spool_provenance?.sequence ?? 0);
}

// The delta split by kind: each kind's growth within the counter, scaled down to the delta when a
// bounded first delta (see above) is smaller than the growth the totals show. When the total grew
// by more than its kinds did (a provider that counts, say, reasoning tokens only in its total), the
// difference is kept as `unattributed`, so the kinds still add up to the delta.
function splitDelta(tokens, previous, delta) {
  const grew = (key) => Math.max(0, (tokens[key] ?? 0) - (previous?.[key] ?? 0));
  const raw = { input: grew("input"), cache_creation: grew("cache_creation"), cache_read: grew("cache_read"), output: grew("output") };
  const sum = raw.input + raw.cache_creation + raw.cache_read + raw.output;
  if (sum < delta) return { ...raw, unattributed: delta - sum };
  if (sum === delta) return raw;
  const scaled = (key) => Math.floor(raw[key] * delta / sum);
  const usage = { input: scaled("input"), cache_creation: scaled("cache_creation"), output: scaled("output") };
  // Cache reads take the rounding remainder, so the kinds add up to exactly the delta.
  return { ...usage, cache_read: delta - usage.input - usage.cache_creation - usage.output };
}

function copyWithDelta(row, delta, slot, usage, calls) {
  const parts = { reread: usage.cache_read, new: usage.input + usage.cache_creation, output: usage.output };
  if (usage.unattributed) parts.unattributed = usage.unattributed;
  const copy = { ...row, delta_tokens: delta, delta_usage: usage, delta_parts: parts, delta_calls: calls };
  Object.defineProperty(copy, "counter_slot", { value: slot, enumerable: false });
  // The spool position is attached as a hidden property, which a spread does not carry over.
  if (row.spool_provenance) Object.defineProperty(copy, "spool_provenance", { value: row.spool_provenance, enumerable: false });
  return copy;
}
