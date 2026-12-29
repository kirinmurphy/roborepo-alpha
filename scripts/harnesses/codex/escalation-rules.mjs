import fs from "node:fs";
import path from "node:path";
import { CODEX_HOOK_APPROVED_BEHAVIORS } from "./hook-approved-commands.mjs";

// Codex's "always allow" choice appends an allow rule to `rules/default.rules`. An allow rule keeps a
// matching command in the sandbox even when the agent asks to escalate it (hook-approved-commands.mjs),
// so such a rule for a guarded RoboRepo command or `git push` silently turns its approval off. This
// finds those lines so doctor and the blocked message can name the exact one to remove.

const ROBOREPO_RULES_FILE = "roborepo.rules";
const RULE = /^\s*prefix_rule\(\s*pattern\s*=\s*(\[.*\])\s*,\s*decision\s*=\s*"allow"\s*\)\s*(?:#.*)?$/;

// The command prefixes whose escalation an allow rule would block: each hook-approved behavior's
// commands, and `git push`.
export function escalatedCommandPatterns(manifest) {
  const patterns = (manifest.behaviors ?? [])
    .filter((behavior) => behavior.kind === "commands" && CODEX_HOOK_APPROVED_BEHAVIORS.includes(behavior.id))
    .flatMap((behavior) => behavior.commands ?? []);
  return [...patterns, ["git", "push"]];
}

// `[{ file, line, text }]` for each allow rule outside RoboRepo's own rules file that covers one of
// `patterns`: a rule whose words lead some guarded command, or start with one. With `command`
// (its words), only rules that match that command.
export function codexEscalationBlockingRules({ codexHome, patterns, command = null }) {
  const found = [];
  for (const file of rulesFiles(codexHome)) {
    let text;
    try { text = fs.readFileSync(file, "utf8"); } catch { continue; }
    text.split("\n").forEach((raw, index) => {
      const words = allowPattern(raw);
      if (!words) return;
      const blocks = command
        ? leads(words, command)
        : patterns.some((pattern) => leads(words, pattern) || leads(pattern, words));
      if (blocks) found.push({ file, line: index + 1, text: raw.trim() });
    });
  }
  return found;
}

function rulesFiles(codexHome) {
  const dir = path.join(codexHome, "rules");
  let names;
  try { names = fs.readdirSync(dir); } catch { return []; }
  return names.filter((name) => name.endsWith(".rules") && name !== ROBOREPO_RULES_FILE).sort().map((name) => path.join(dir, name));
}

// The rule's words, each a list of the alternatives Codex accepts there, or null for any other line.
function allowPattern(line) {
  const match = RULE.exec(line);
  if (!match) return null;
  let pattern;
  try { pattern = JSON.parse(match[1]); } catch { return null; }
  if (!Array.isArray(pattern) || !pattern.length) return null;
  const words = pattern.map((item) => (Array.isArray(item) ? item : [item]));
  return words.every((alternatives) => alternatives.length && alternatives.every((word) => typeof word === "string")) ? words : null;
}

// Whether `prefix` (rule words or plain words) leads `words`.
function leads(prefix, words) {
  if (prefix.length > words.length) return false;
  return prefix.every((item, index) => {
    const options = Array.isArray(item) ? item : [item];
    const target = Array.isArray(words[index]) ? words[index] : [words[index]];
    return target.some((word) => options.includes(word));
  });
}
