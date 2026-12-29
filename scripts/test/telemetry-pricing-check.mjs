#!/usr/bin/env node
// The price table and the arithmetic on it, against numbers worked out by hand: each kind of token,
// how a model id finds its entry, what stays unpriced, and what the table refuses.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { captureStake, hasPrice, newTextPrice, newTextStake, priceUsage, validatePriceRatios } from "../cli/telemetry-analysis/pricing.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const table = JSON.parse(fs.readFileSync(path.join(repoRoot, "manifests/platform/token-price-ratios.json"), "utf8"));
// Ratios used below: opus-5-5 writes 1.25x (5m) and 2x (1h), reads 0.05x, output 5x. gpt-5.5 lists no
// write price, reads 0.1x, output 6x.
const OPUS = "claude-opus-5-5";
const NO_WRITE_PRICE = "gpt-5.5";
const UNKNOWN = "some-new-model";

testEachKindHasItsPrice();
testUnknownLifetimeIsAssumedAtTheLowestRatio();
testLifetimeTheModelDoesNotListIsUnknown();
testUnpricedUsage();
testModelIdMatching();
testNewTextPrice();
testCaptureStake();
testShippedTable();
testTableRefusesBadEntries();
console.log("telemetry pricing checks passed");

function testEachKindHasItsPrice() {
  const priced = priceUsage({ input: 1000, cache_creation: 300, cache_read: 100_000, output: 40 }, { "5m": 200, "1h": 100 }, OPUS);
  assert.deepEqual(priced.cost, { input: 1000, cache_creation: 200 * 1.25 + 100 * 2, cache_read: 5000, output: 200, total: 6650 });
  assert.equal(priced.unpriced_tokens, 0);
  assert.equal(priced.assumed_write_tokens, 0);
}

function testUnknownLifetimeIsAssumedAtTheLowestRatio() {
  const priced = priceUsage({ cache_creation: 1000 }, { "1h": 400 }, OPUS);
  assert.equal(priced.cost.total, 400 * 2 + 600 * 1.25);
  assert.equal(priced.assumed_write_tokens, 600);
}

function testLifetimeTheModelDoesNotListIsUnknown() {
  const priced = priceUsage({ cache_creation: 1000 }, { "1h": 1000 }, "gpt-6-sol");
  assert.equal(priced.cost.total, 1250, "that model lists 30-minute and 12-hour writes only");
  assert.equal(priced.assumed_write_tokens, 1000);
}

function testUnpricedUsage() {
  const usage = { input: 10, cache_creation: 20, cache_read: 30, output: 40 };
  const unknown = priceUsage(usage, {}, UNKNOWN);
  assert.deepEqual([unknown.cost.total, unknown.unpriced_tokens, unknown.assumed_write_tokens], [0, 100, 0]);
  assert.equal(priceUsage(usage, {}, null).unpriced_tokens, 100, "a capture that names no model");

  const noWrites = priceUsage(usage, {}, NO_WRITE_PRICE);
  assert.deepEqual([noWrites.cost.total, noWrites.unpriced_tokens], [10 + 3 + 240, 20], "only the cache writes lack a price");

  const extra = priceUsage({ input: 10, unattributed: 5 }, {}, OPUS);
  assert.deepEqual([extra.cost.total, extra.unpriced_tokens], [10, 5], "growth no kind explains");
  assert.deepEqual([unknown, noWrites, extra].map((priced) => priced.unpriced_model), [UNKNOWN, NO_WRITE_PRICE, null], "a model is named only when its price is missing");
}

function testModelIdMatching() {
  for (const id of [OPUS, `anthropic/${OPUS}`, `router/anthropic/${OPUS}`, `${OPUS}[1m]`, `${OPUS}-20261101`, `anthropic/${OPUS}-20261101[1m]`]) assert.ok(hasPrice(id), id);
  for (const id of ["claude-opus-5-55", "claude-opus", "claude-opus-5-5-fast", "constructor", "", null, undefined]) assert.ok(!hasPrice(id), `${id} has no entry of its own`);
}

function testNewTextPrice() {
  const price = (usage, writes, model = OPUS) => newTextPrice(priceUsage(usage, writes, model), model);
  assert.equal(price({ input: 100, cache_creation: 300 }, { "1h": 300 }), (100 + 600) / 400);
  assert.equal(price({ cache_read: 5000, output: 10 }, {}), 1, "no new text");
  assert.equal(price({ cache_read: 5000 }, {}, UNKNOWN), null);
  assert.equal(price({ cache_creation: 300 }, {}, NO_WRITE_PRICE), null, "its only new text has no price");
  assert.equal(price({ input: 100, cache_creation: 300 }, {}, NO_WRITE_PRICE), 1, "the priced part answers for the rest");
}

function testCaptureStake() {
  const capture = (model) => ({ session: { model }, delta_usage: { input: 100, cache_creation: 0, cache_read: 2000, output: 0 }, delta_cache_writes: {} });
  assert.deepEqual(captureStake(capture(OPUS)), { cost: 200, unpriced_tokens: 0, unpriced_models: [] });
  assert.deepEqual(captureStake(capture(OPUS), 0.25), { cost: 50, unpriced_tokens: 0, unpriced_models: [] });
  assert.deepEqual(captureStake(capture(UNKNOWN), 0.5), { cost: 0, unpriced_tokens: 1050, unpriced_models: [UNKNOWN] });
  assert.equal(newTextStake(capture(OPUS), 700).cost, 700);
  assert.deepEqual(newTextStake(capture(UNKNOWN), 700), { cost: 0, unpriced_tokens: 700, unpriced_models: [UNKNOWN] });
}

function testShippedTable() {
  validatePriceRatios(table);
  for (const id of ["claude-opus-5-6", "claude-sonnet-5-5", "claude-fable-5-2", "claude-haiku-5-5", "gpt-6.3-astra", "gpt-6-sol", "gpt-5.6-luna"]) assert.ok(hasPrice(id), id);
  // A reread is what caching is for: it always costs less than new text, and writing it never does.
  for (const [model, entry] of Object.entries(table)) {
    assert.ok(entry.cache_read < 1 && entry.output > 1, model);
    assert.ok(Object.values(entry.cache_write ?? {}).every((ratio) => ratio >= 1), model);
  }
}

function testTableRefusesBadEntries() {
  const good = { cache_write: { "5m": 1.25 }, cache_read: 0.1, output: 5, source: "https://example.com/pricing", checked: "2026-12-29" };
  const refuses = (change, pattern, id = "model-x") => assert.throws(() => validatePriceRatios({ [id]: { ...good, ...change } }), pattern);
  validatePriceRatios({ "model-x": good });
  validatePriceRatios({ "model-x": { ...good, cache_write: undefined } });
  refuses({ source: undefined }, /model-x: source/);
  refuses({ checked: undefined }, /model-x: checked/);
  refuses({ checked: "last week" }, /model-x: checked/);
  refuses({ cache_read: undefined }, /cache_read/);
  refuses({ output: 0 }, /output/);
  refuses({ cache_write: {} }, /cache_write/);
  refuses({}, /must be written as model-x/, "vendor/model-x[1m]");
}
