// Per-turn waste ledger behind the report's flagged-token totals and the actions ranked from
// them.
//
// Each waste source (repeated commands, redundant reads, spike excess, redundant full-suite runs,
// full-suite reruns on an unchanged failure) nominates turns (captures) with a token amount. A turn
// is counted ONCE: if several sources nominate it, only the largest amount survives, attributed to
// that source. Category totals therefore partition the overall total rather than overlapping. Tokens
// decide which source keeps a turn, and the turn's cost follows that choice.

import { addStake, emptyStake } from "./telemetry-analysis/pricing.mjs";

// Tie-break order when two sources nominate the same amount for one turn.
export const WASTE_CATEGORIES = ["loops", "reads", "spikes", "testing", "failing_reruns"];

export function createWasteLedger() {
  const turns = new Map();
  return {
    // `stake` is what the nominated tokens cost (telemetry-analysis/pricing.mjs).
    add(event, category, tokens, stake) {
      if (!event || !(tokens > 0)) return;
      const current = turns.get(event);
      const better = !current || tokens > current.tokens
        || (tokens === current.tokens && WASTE_CATEGORIES.indexOf(category) < WASTE_CATEGORIES.indexOf(current.category));
      if (better) turns.set(event, { category, tokens, stake });
    },
    // { all: { total, categories: { loops, reads, spikes, testing, failing_reruns } } } in tokens.
    // `all.stakes` holds what each category's tokens cost. `all.sessions` lists, per category, the
    // sessions its tokens came from as { harness, session_id, tokens, cost }, most tokens first.
    summarize() {
      const all = {
        total: 0,
        categories: Object.fromEntries(WASTE_CATEGORIES.map((key) => [key, 0])),
        stakes: Object.fromEntries(WASTE_CATEGORIES.map((key) => [key, emptyStake()])),
      };
      const bySession = Object.fromEntries(WASTE_CATEGORIES.map((key) => [key, new Map()]));
      for (const [event, { category, tokens, stake }] of turns) {
        const key = JSON.stringify([event.harness ?? null, event.session_id || "unknown"]);
        const row = bySession[category].get(key) ?? { harness: event.harness ?? null, session_id: event.session_id || "unknown", tokens: 0, cost: 0 };
        row.tokens += tokens;
        row.cost += stake.cost;
        bySession[category].set(key, row);
        all.categories[category] += tokens;
        addStake(all.stakes[category], stake);
        all.total += tokens;
      }
      all.sessions = Object.fromEntries(Object.entries(bySession)
        .map(([key, rows]) => [key, [...rows.values()].sort((a, b) => b.tokens - a.tokens)]));
      return { all };
    },
  };
}
