import { formatCount } from "../telemetry-format.mjs";
import { hasTokens, hasRateLimitsCapability } from "./captures.mjs";
import { hasPrice, pricedModel } from "./pricing.mjs";

// One warning per harness and model with usage but no entry in the price table, most tokens first.
export function unpricedModelWarnings(captures) {
  const byModel = new Map();
  for (const event of captures) {
    const model = pricedModel(event);
    if (!model || hasPrice(model) || !(event.delta_tokens > 0)) continue;
    const harness = event.harness || "unknown";
    const key = JSON.stringify([harness, model]);
    const row = byModel.get(key) ?? { type: "unpriced_model", harness, model, events: 0, tokens: 0 };
    row.events += 1;
    row.tokens += event.delta_tokens;
    byModel.set(key, row);
  }
  return [...byModel.values()].sort((a, b) => b.tokens - a.tokens)
    .map((row) => ({ ...row, hint: `no price is known for ${row.model}, so its ${formatCount(row.tokens)} tokens are left out of every cost` }));
}

export function dataQualityWarnings(events) {
  const warnings = [];
  const byHarness = new Map();
  for (const event of events) {
    const harness = event.harness || "unknown";
    const cur = byHarness.get(harness) || { events: 0, tokenRecords: 0, nonzeroTokenRecords: 0, unsupported: 0, rateLimited: 0 };
    cur.events += 1;
    if (hasTokens(event)) {
      cur.tokenRecords += 1;
      if ((event.tokens?.total || 0) > 0) cur.nonzeroTokenRecords += 1;
    }
    if (event.details?.unsupported_usage_seen) cur.unsupported += 1;
    if (hasRateLimitsCapability(harness) && event.details?.codex_rate_limits) cur.rateLimited += 1;
    byHarness.set(harness, cur);
  }
  for (const [harness, cur] of byHarness) {
    if (cur.events > 0 && cur.nonzeroTokenRecords === 0) {
      warnings.push({
        type: "missing_token_data",
        harness,
        events: cur.events,
        token_records: cur.tokenRecords,
        hint: "events exist but no nonzero token records were parsed",
      });
    }
    if (cur.unsupported > 0) {
      warnings.push({
        type: "unsupported_usage_schema",
        harness,
        events: cur.unsupported,
        hint: "transcript usage records were present but not in a supported schema",
      });
    }
    if (hasRateLimitsCapability(harness) && cur.nonzeroTokenRecords > 0 && cur.rateLimited === 0) {
      warnings.push({
        type: "rate_limit_unavailable",
        harness,
        events: cur.nonzeroTokenRecords,
        hint: "Codex token data present but no provider rate-limit records were captured",
      });
    }
  }
  return warnings;
}
