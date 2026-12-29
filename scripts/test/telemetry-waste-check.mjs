// Identifiable-waste ledger: every turn is counted once, under the source that nominates the most
// tokens, so category totals add up exactly to the headline total (no overlapping upper bound).
import assert from "node:assert/strict";
import { createWasteLedger } from "../cli/telemetry-waste.mjs";
import { analyzeTelemetry } from "../cli/telemetry-analyze.mjs";

const stake = (cost, unpriced_tokens = 0, unpriced_models = []) => ({ cost, unpriced_tokens, unpriced_models });

// Ledger: the largest nomination wins; ties go to the earlier-listed category; zero/negative ignored.
{
  const ledger = createWasteLedger();
  const turn = { ts: "2026-06-10T00:00:00.000Z" };
  ledger.add(turn, "spikes", 600, stake(9000));
  ledger.add(turn, "loops", 1000, stake(70));
  ledger.add(turn, "testing", 1000, stake(8000));
  const tie = { ts: "2026-06-10T00:00:01.000Z" };
  ledger.add(tie, "testing", 50, stake(1));
  ledger.add(tie, "reads", 50, stake(20, 10, ["m"]));
  ledger.add({ ts: "2026-06-10T00:00:02.000Z" }, "reads", 0, stake(5));
  ledger.add({ ts: "2026-06-10T00:00:03.000Z" }, "reads", -5, stake(5));
  const { all } = ledger.summarize();
  assert.deepEqual(all.categories, { loops: 1000, reads: 50, spikes: 0, testing: 0, failing_reruns: 0 });
  assert.equal(all.total, 1050);
  assert.deepEqual(all.stakes, { loops: stake(70), reads: stake(20, 10, ["m"]), spikes: stake(0), testing: stake(0), failing_reruns: stake(0) },
    "a turn's cost goes to the problem its tokens chose, also when another would cost more");
  assert.deepEqual(all.sessions.loops, [{ harness: null, session_id: "unknown", tokens: 1000, cost: 70 }]);
}

// End to end: a runaway loop whose repeat turns are also spikes is counted once, as a loop.
{
  const base = Date.parse("2026-06-10T00:00:00.000Z");
  let n = 0;
  // Totals are cumulative per session, so each event adds its delta to the session's running total.
  const totals = new Map();
  const event = (session, tool, delta, extra = {}) => {
    const total = (totals.get(session) ?? 0) + delta;
    totals.set(session, total);
    return {
      schema: 3, harness: "claude", event: "PostToolUse", session_id: session, ts: new Date(base + (n++) * 60000).toISOString(),
      repo: { label: "demo" }, tool: { name: tool, is_mcp: false, command_hash: `${session}-command` }, session: { model: "claude-opus-5-5" },
      tokens: { input: total, output: 0, cache_creation: 0, cache_read: 0, total }, ...extra,
    };
  };
  const events = [];
  for (let i = 0; i < 400; i++) events.push(event(`quiet-${i}`, "Edit", 1000));
  const loopDeltas = Array.from({ length: 10 }, () => 300_000);
  for (const delta of loopDeltas) events.push(event("runaway", "Grep", delta));
  const report = analyzeTelemetry(events, {});
  const repeats = loopDeltas.slice(1).reduce((sum, value) => sum + value, 0);
  assert.ok(report.loops.length === 1 && report.loops[0].wasted_tokens === repeats, "loop detected");
  assert.ok(report.spike_threshold > 0 && report.spike_threshold < 300_000, "loop turns are spikes too");
  const { all } = report.waste;
  assert.equal(all.categories.loops, repeats);
  assert.equal(all.stakes.loops.cost, repeats, "fresh input costs 1 a token");
  assert.equal(all.stakes.spikes.cost, all.categories.spikes, "only the part above the threshold");
  // The only spike turn outside the loop's repeats is the first call; its excess counts as a spike.
  assert.equal(all.categories.spikes, 300_000 - report.spike_threshold);
  assert.equal(all.total, Object.values(all.categories).reduce((sum, value) => sum + value, 0));
  const totalTokens = report.timeline.reduce((sum, point) => sum + point.delta, 0);
  assert.ok(all.total <= totalTokens, "waste never exceeds total usage");
}
// Over-testing is only full-suite reruns with no edit since the previous test run.
{
  const base = Date.parse("2026-06-10T00:00:00.000Z");
  let n = 0;
  const event = (session, delta, extra = {}) => ({
    schema: 3, harness: "claude", event: "PostToolUse", session_id: session, ts: new Date(base + (n++) * 60000).toISOString(),
    repo: { label: "demo" }, tool: { name: "Bash", is_mcp: false }, delta_tokens: delta,
    tokens: { input: delta, output: 0, cache_creation: 0, cache_read: 0, total: delta }, ...extra,
  });
  const test = (scope, edited) => ({ operation: { category: "test", scope }, intervening: { edit_since_last_test: edited } });
  const events = [];
  for (let i = 0; i < 400; i++) events.push(event(`quiet-${i}`, 1000));
  events.push(event("tests", 2000, test("full", false)));   // redundant rerun: counts
  events.push(event("tests", 2000, test("full", true)));    // edit happened first: not waste
  events.push(event("tests", 2000, test("targeted", false))); // targeted run: not waste
  const { all } = analyzeTelemetry(events, {}).waste;
  assert.equal(all.categories.testing, 2000);
}
console.log("ok: telemetry waste ledger");
