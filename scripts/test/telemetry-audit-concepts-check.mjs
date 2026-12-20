#!/usr/bin/env node
// The telemetry audit explains each action from its concepts reference, looked up by the action's
// kind. A new kind without an entry would leave the audit to make an explanation up.
import assert from "node:assert/strict";
import fs from "node:fs";
import { ACTION_KINDS } from "../cli/telemetry-schemas/marker-schema.mjs";

const reference = fs.readFileSync(new URL("../../globals/packages/telemetry-audit/skills/telemetry-audit/references/concepts.md", import.meta.url), "utf8");
const entries = new Map(reference.split(/^## /m).slice(1).map((section) => {
  const [heading, ...body] = section.split("\n");
  return [heading.trim(), body.join("\n").trim()];
}));

assert.deepEqual([...entries.keys()].sort(), [...ACTION_KINDS].sort(), "one concepts entry per action kind, and no others");
for (const [kind, body] of entries) assert.ok(body.length > 100, `${kind} is explained`);
console.log("telemetry audit concepts checks passed");
