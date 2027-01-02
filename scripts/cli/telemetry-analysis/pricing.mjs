import fs from "node:fs";
import path from "node:path";
import { repoRoot } from "../paths.mjs";
import { PLACEHOLDER_MODEL } from "../../harnesses/transcript-parse.mjs";

// What usage costs, in cost units: one unit is the price of one fresh input token on the same
// model. Ratios come from a data file with one entry per model, so a new model needs an entry there
// and nothing here. Usage without a known price is counted as unpriced tokens, never guessed.

const RATIOS_FILE = path.join(repoRoot, "manifests", "platform", "token-price-ratios.json");
const PRICE_RATIOS = validatePriceRatios(JSON.parse(fs.readFileSync(RATIOS_FILE, "utf8")));

// Returns the table unchanged, or throws naming the first entry that breaks a rule. `cache_write` is
// optional, because some models publish no price for it.
export function validatePriceRatios(table) {
  const positive = (value) => typeof value === "number" && Number.isFinite(value) && value > 0;
  for (const [model, entry] of Object.entries(table)) {
    const refuse = (problem) => { throw new Error(`token price ratios for ${model}: ${problem}`); };
    if (priceId(model) !== model) refuse(`the id must be written as ${priceId(model)}`);
    if (!positive(entry.cache_read)) refuse("cache_read must be a positive number");
    if (!positive(entry.output)) refuse("output must be a positive number");
    if (entry.cache_write !== undefined) {
      const ratios = Object.values(entry.cache_write ?? {});
      if (!ratios.length || !ratios.every(positive)) refuse("cache_write must hold a positive number per lifetime");
    }
    if (!/^https:\/\/\S+$/.test(entry.source ?? "")) refuse("source must be the https page the prices were read from");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(entry.checked ?? "")) refuse("checked must be the date the prices were read (YYYY-MM-DD)");
  }
  return table;
}

// The id a model is listed under: without a provider prefix (`openai/`), a bracketed suffix (`[1m]`)
// or an eight-digit date. Nothing else is dropped, so a model never takes a relative's prices.
function priceId(model) {
  return model.replace(/^.*\//, "").replace(/\[[^\]]*\]$/, "").replace(/-\d{8}$/, "");
}

export function hasPrice(model) {
  return ratiosFor(model) != null;
}

function ratiosFor(model) {
  const id = model == null ? null : priceId(model);
  return id != null && Object.hasOwn(PRICE_RATIOS, id) ? PRICE_RATIOS[id] : null;
}

// The model a capture names, or null. The placeholder is what a harness writes on its own notices.
export function namedModel(capture) {
  const model = capture.session?.model;
  return model && model !== PLACEHOLDER_MODEL ? model : null;
}

// The model a capture is priced by. withCounterDeltas settles it for a capture that names none.
export function pricedModel(capture) {
  return capture.priced_model ?? namedModel(capture);
}

const PRICED_KINDS = ["input", "cache_creation", "cache_read", "output"];

// Priced usage, as priceUsage returns it and addPriced adds it up:
//   cost                  cost units by kind and in total, for the priced part only
//   unpriced_tokens       tokens with no known price
//   assumed_write_tokens  cache writes of unknown lifetime, priced at the model's lowest write ratio
//   new_text              fresh input and cache writes, as priced and unpriced tokens
// priceUsage adds `unpriced_model`: the model whose price is missing, or null. Usage of no known kind
// is unpriced on any model, so it names none.
export function emptyPriced() {
  return {
    cost: { input: 0, cache_creation: 0, cache_read: 0, output: 0, total: 0 },
    unpriced_tokens: 0, assumed_write_tokens: 0, new_text: { priced: 0, unpriced: 0 },
  };
}

export function addPriced(target, added) {
  for (const kind of Object.keys(target.cost)) target.cost[kind] += added.cost[kind];
  target.unpriced_tokens += added.unpriced_tokens;
  target.assumed_write_tokens += added.assumed_write_tokens;
  target.new_text.priced += added.new_text.priced;
  target.new_text.unpriced += added.new_text.unpriced;
}

// `cacheWrites` says how much of `usage.cache_creation` was stored for each lifetime. What it does
// not explain, or names a lifetime the model has no price for, has an unknown lifetime.
export function priceUsage(usage, cacheWrites, model) {
  const ratios = ratiosFor(model);
  const priced = emptyPriced();
  const { cost, new_text: newText } = priced;
  const tokens = (kind) => usage?.[kind] ?? 0;
  const input = tokens("input"), writes = tokens("cache_creation");
  priced.unpriced_tokens = tokens("unattributed");
  if (!ratios) {
    priced.unpriced_tokens += PRICED_KINDS.reduce((sum, kind) => sum + tokens(kind), 0);
    newText.unpriced = input + writes;
    return { ...priced, unpriced_model: model ?? null };
  }
  cost.input = input;
  cost.cache_read = tokens("cache_read") * ratios.cache_read;
  cost.output = tokens("output") * ratios.output;
  newText.priced = input;
  if (ratios.cache_write) {
    let unknown = writes;
    for (const [lifetime, written] of Object.entries(cacheWrites ?? {})) {
      if (!Object.hasOwn(ratios.cache_write, lifetime)) continue;
      cost.cache_creation += written * ratios.cache_write[lifetime];
      unknown -= written;
    }
    cost.cache_creation += unknown * Math.min(...Object.values(ratios.cache_write));
    priced.assumed_write_tokens = unknown;
    newText.priced += writes;
  } else {
    priced.unpriced_tokens += writes;
    newText.unpriced = writes;
  }
  cost.total = PRICED_KINDS.reduce((sum, kind) => sum + cost[kind], 0);
  return { ...priced, unpriced_model: newText.unpriced > 0 ? model : null };
}

// What one capture added, priced by its model.
export function priceCapture(capture) {
  return priceUsage(capture.delta_usage, capture.delta_cache_writes, pricedModel(capture));
}

export function cacheReadPrice(model) {
  return ratiosFor(model)?.cache_read ?? null;
}

// The average price of one token of new text in some priced usage: 1 when it holds none, and null
// when `model` or all of the new text has no price.
export function newTextPrice({ cost, new_text: newText }, model) {
  if (!hasPrice(model)) return null;
  if (newText.priced > 0) return (cost.input + cost.cache_creation) / newText.priced;
  return newText.unpriced > 0 ? null : 1;
}

// --- cost at stake --------------------------------------------------------------------------------

// What a problem could save, or a part of it: cost units, the tokens left out of them because they
// have no price, and the models those ran on.
export function emptyStake() {
  return { cost: 0, unpriced_tokens: 0, unpriced_models: [] };
}

export function addStake(target, added) {
  target.cost += added.cost;
  target.unpriced_tokens += added.unpriced_tokens;
  for (const model of added.unpriced_models) if (!target.unpriced_models.includes(model)) target.unpriced_models.push(model);
  return target;
}

export function unpricedStake(tokens, model) {
  return { cost: 0, unpriced_tokens: tokens, unpriced_models: tokens > 0 && model ? [model] : [] };
}

// A share of what one capture added: all of it, or the part above a threshold.
export function captureStake(capture, share = 1) {
  const { cost, unpriced_tokens: unpriced, unpriced_model: model } = priceCapture(capture);
  return { ...unpricedStake(unpriced * share, model), cost: cost.total * share };
}

// `tokens` of text that entered context with a capture, at the price of the capture's new text.
export function newTextStake(capture, tokens) {
  const model = pricedModel(capture);
  const price = newTextPrice(priceCapture(capture), model);
  return price == null ? unpricedStake(tokens, model) : { ...emptyStake(), cost: tokens * price };
}
