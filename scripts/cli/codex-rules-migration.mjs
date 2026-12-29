#!/usr/bin/env node
// Moves RoboRepo's Codex command rules out of `~/.codex/rules/default.rules`.
//
// RoboRepo now installs its rules as `rules/roborepo.rules`, a file only RoboRepo writes. Codex
// loads every `*.rules` file in that directory and the most restrictive decision wins, so the
// rules apply no matter what `default.rules` holds. `default.rules` belongs to Codex and the user:
// Codex appends "always allow" approvals there. Earlier installs copied RoboRepo's rules into
// `default.rules`, so this strips every line that also appears in RoboRepo's rules file and keeps
// the rest (the user's own approvals). The original is backed up before it is changed.
//
// Usage: codex-rules-migration.mjs <codex-home> <roborepo-rules-source> [--dry-run]
import fs from "node:fs";
import path from "node:path";
import { stateRoot } from "./paths.mjs";
import { isMainModule } from "./roots.mjs";

// Allow rules RoboRepo once shipped and no longer does, so the shipped rules file cannot name them. An
// allow rule makes Codex ignore an escalation request for the command, which would block the guarded
// commands' approval and stop the user approving a raw commit or push outside the sandbox. Codex's own
// "always allow" writes the same text, so a line identical to one of these is removed whoever wrote it.
const RETIRED_ALLOW_RULES = Object.freeze([
  ["git", "add"], ["git", "commit"], ["git", "push"],
  ...["init", "show", "save", "approve", "config", "order", "promote", "start", "submit", "reopen", "close", "archive", "preflight", "merge-readiness", "approval", "report", "landed", "validate", "repair", "sync-base", "stop-servers"].map((verb) => ["roborepo", "plans", verb]),
  ...["fetch", "pr-body", "pr-ready", "ci", "retry-ci", "follow-up", "request-review", "update-main", "worktree", "wrap-up"].map((verb) => ["roborepo", "delivery", verb]),
  ["roborepo", "delivery", "review-threads", "list"],
]);
export const RETIRED_RULE_LINES = Object.freeze(RETIRED_ALLOW_RULES.map((pattern) => `prefix_rule(pattern=[${pattern.map((word) => JSON.stringify(word)).join(", ")}], decision="allow")`));

export function planDefaultRulesMigration(defaultRulesText, roborepoRulesText) {
  const owned = new Set([...roborepoRulesText.split("\n"), ...RETIRED_RULE_LINES].map((line) => line.trim()).filter(Boolean));
  const lines = defaultRulesText.split("\n");
  const kept = lines.filter((line) => !owned.has(line.trim()));
  const removed = lines.length - kept.length;
  if (removed === 0) return { removed: 0, text: defaultRulesText };
  const text = kept.some((line) => line.trim()) ? `${kept.join("\n").replace(/\n+$/, "")}\n` : "";
  return { removed, text };
}

export function migrateCodexDefaultRules({ codexHome, sourcePath, dryRun = false, backupRoot, log = console.log }) {
  const target = path.join(codexHome, "rules", "default.rules");
  let stat;
  try {
    stat = fs.lstatSync(target);
  } catch {
    return { changed: false };
  }
  // A symlink would point at someone else's file (an old link into a checkout, or a dotfiles repo):
  // leave it alone rather than rewrite the file behind it.
  if (!stat.isFile()) return { changed: false };

  const current = fs.readFileSync(target, "utf8");
  const plan = planDefaultRulesMigration(current, fs.readFileSync(sourcePath, "utf8"));
  if (plan.removed === 0) return { changed: false };

  // Millisecond stamp plus pid keeps names sortable; COPYFILE_EXCL below refuses to overwrite one.
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("Z", "");
  const backup = path.join(backupRoot ?? path.join(stateRoot, "backups", "codex-rules"), `default.rules.${stamp}-${process.pid}`);
  const summary = `${plan.removed} RoboRepo rule line(s) from ${target} (now in roborepo.rules)`;
  if (dryRun) {
    log(`would remove ${summary}; backup -> ${backup}`);
    return { changed: true, backup, removed: plan.removed };
  }
  fs.mkdirSync(path.dirname(backup), { recursive: true });
  fs.copyFileSync(target, backup, fs.constants.COPYFILE_EXCL);
  fs.writeFileSync(target, plan.text);
  log(`removed ${summary}; backup -> ${backup}`);
  return { changed: true, backup, removed: plan.removed };
}

if (isMainModule(import.meta.url)) {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const [codexHome, sourcePath] = args.filter((arg) => arg !== "--dry-run");
  if (!codexHome || !sourcePath) {
    console.error("usage: codex-rules-migration.mjs <codex-home> <roborepo-rules-source> [--dry-run]");
    process.exit(2);
  }
  migrateCodexDefaultRules({ codexHome, sourcePath, dryRun });
}
