// Per-turn waste ledger behind the Tokens page's flagged-token totals and the actions ranked from
// them.
//
// Each waste source (repeated commands, redundant reads, spike excess, redundant full-suite runs,
// full-suite reruns on an unchanged failure) nominates turns (captures) with a token amount. A turn is counted ONCE: if several sources
// nominate it, only the largest amount survives, attributed to that source. Category totals
// therefore partition the overall total rather than overlapping.

// Tie-break order when two sources nominate the same amount for one turn.
export const WASTE_CATEGORIES = ["loops", "reads", "spikes", "testing", "failing_reruns"];
const WEEK_MS = 7 * 86400000;

export function createWasteLedger() {
  const turns = new Map();
  return {
    add(event, category, tokens) {
      if (!event || !(tokens > 0)) return;
      const current = turns.get(event);
      const better = !current || tokens > current.tokens
        || (tokens === current.tokens && WASTE_CATEGORIES.indexOf(category) < WASTE_CATEGORIES.indexOf(current.category));
      if (better) turns.set(event, { category, tokens });
    },
    // { all, week } — each { total, categories: { loops, reads, spikes, testing, failing_reruns } } in tokens.
    // The week window is the trailing 7 days ending at latestTs, matching the week usage card.
    // `all.sessions` lists, per category, the sessions its tokens came from as
    // { harness, session_id, tokens }, largest first.
    summarize(latestTs) {
      const cutoff = latestTs ? new Date(Date.parse(latestTs) - WEEK_MS).toISOString() : null;
      const blank = () => ({ total: 0, categories: Object.fromEntries(WASTE_CATEGORIES.map((key) => [key, 0])) });
      const all = blank();
      const week = blank();
      const bySession = Object.fromEntries(WASTE_CATEGORIES.map((key) => [key, new Map()]));
      for (const [event, { category, tokens }] of turns) {
        const key = JSON.stringify([event.harness ?? null, event.session_id || "unknown"]);
        const row = bySession[category].get(key) ?? { harness: event.harness ?? null, session_id: event.session_id || "unknown", tokens: 0 };
        row.tokens += tokens;
        bySession[category].set(key, row);
        all.categories[category] += tokens;
        all.total += tokens;
        if (cutoff && event.ts >= cutoff) {
          week.categories[category] += tokens;
          week.total += tokens;
        }
      }
      all.sessions = Object.fromEntries(Object.entries(bySession)
        .map(([key, rows]) => [key, [...rows.values()].sort((a, b) => b.tokens - a.tokens)]));
      return { all, week };
    },
  };
}
