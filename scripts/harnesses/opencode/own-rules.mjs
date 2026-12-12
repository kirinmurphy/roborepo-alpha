// Which entries of opencode.json's `permissions` and `policies` lists are RoboRepo's and which the
// person wrote. Both live in one file, so each render records the rules it wrote, as short hashes in
// RoboRepo's plugin entry (`options.renderedRules`). An entry with no hash there is the person's: it
// survives every render, and uninstall leaves it.

import crypto from "node:crypto";

export const RULE_LISTS = Object.freeze(["permissions", "policies"]);

// OpenCode applies the last matching entry of each list, so the order decides who wins:
//   permissions  the person's rules come last and win, even where they loosen a RoboRepo ask.
//   policies     RoboRepo's come last. It renders only denies there, so its hard denies hold whatever
//                the person allows, and the person's own denies hold too.
export function combineRules(list, ours, theirs) {
  return list === "policies" ? [...theirs, ...ours] : [...ours, ...theirs];
}

export function recordRules(lists) {
  return RULE_LISTS.flatMap((list) => (lists[list] ?? []).map((rule) => ruleHash(list, rule)));
}

// The person's entries of one list. Each recorded rule accounts for one entry, so a person's copy of
// a RoboRepo rule stays theirs.
export function personRules(config, list, record) {
  const ours = new Set(record);
  return (Array.isArray(config?.[list]) ? config[list] : []).filter((rule) => !ours.delete(ruleHash(list, rule)));
}

function ruleHash(list, rule) {
  return crypto.createHash("sha256").update(JSON.stringify([list, rule?.action, rule?.resource, rule?.effect])).digest("hex").slice(0, 10);
}
