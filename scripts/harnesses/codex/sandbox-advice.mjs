import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { codexEscalationBlockingRules } from "./escalation-rules.mjs";

// What a guarded command run by Codex says when the sandbox would block it, and the Codex-only checks
// it makes before contacting a remote. The platform (scripts/cli/sandbox-preflight.mjs) finds the
// blocked paths and formats the message; this module supplies only what is Codex's.
//
// CODEX_SANDBOX stays set in a command the user or the approval hook approved, so a command cannot
// tell whether it already runs escalated. The advice therefore covers both: rerun with escalation,
// and if that run is blocked too, have the user fix the folder.

// Codex sets this in every command it runs.
export const CODEX_COMMAND_ENVIRONMENT = "CODEX_THREAD_ID";

const codexHome = (env) => env.CODEX_HOME || path.join(os.homedir(), ".codex");

// A check that fails before the command contacts `remoteUrl`: `{ kind: "network" }` when the profile
// keeps the network off, `{ kind: "ssh" }` when the remote uses SSH while the credential rules hide
// `~/.ssh`, or null.
export function codexRemoteBlock({ remoteUrl, env = process.env, secretsHidden = true }) {
  // A remote on this machine (a path or file: URL) needs no network.
  if (isLocalRemote(remoteUrl)) return null;
  if (env.CODEX_SANDBOX_NETWORK_DISABLED === "1") return { kind: "network" };
  if (secretsHidden && isSshRemote(remoteUrl)) return { kind: "ssh" };
  return null;
}

// `{ actor: "agent" | "user", text }`: the smallest next step that works.
export function codexBlockedAdvice({ kind, primary, commandWords, command, hookApproved, env = process.env }) {
  const home = codexHome(env);
  if (kind === "network") {
    return { actor: "user", text: "Codex's sandbox keeps the network off. For GitHub, turn on the GitHub agent identity (`roborepo git github setup`), which opens only GitHub's hosts. For another host, the Config panel's online switch works but opens every host to every Codex command." };
  }
  if (kind === "ssh") {
    return { actor: "user", text: `This repo's remote uses SSH, and RoboRepo's credential rules hide ~/.ssh from Codex. For GitHub, turn on the GitHub agent identity (\`roborepo git github setup\`), which sends agents' Git calls over HTTPS and leaves the remote as it is. Otherwise switch the remote to its HTTPS address, or run \`${command}\` in your own terminal.` };
  }
  if (approvalsOff(home)) {
    return { actor: "user", text: `Codex approvals are off (approval_policy = "never"), so no command can run outside the sandbox. Run \`${command}\` in your own terminal, or turn approvals on in Codex.` };
  }
  const rule = codexEscalationBlockingRules({ codexHome: home, patterns: [], command: commandWords })[0];
  if (rule) {
    return { actor: "user", text: `Remove \`${rule.text}\` from ${rule.file} (line ${rule.line}). That "always allow" rule makes Codex ignore the escalation request, so this command cannot be approved.` };
  }
  // Trust matters only to the approval hook; a command it never approves goes to the user anyway.
  if (hookApproved && !codexTrustsRepository(primary, home)) {
    return { actor: "user", text: "Trust this repo in Codex (open it in Codex and accept the trust prompt), then ask the agent to run the command again." };
  }
  const approval = hookApproved
    ? "RoboRepo approves it. If Codex asks the user instead, RoboRepo's approval hook still needs review in Codex (Settings → Hooks)."
    : "Codex asks the user to approve it.";
  return { actor: "agent", text: `Run this exact command again with require_escalated. ${approval} If that run is blocked too, tell the user to fix the ownership or permissions of the folders listed.` };
}

// Whether ~/.codex/config.toml lists `primary` as a trusted project. RoboRepo's approval hook reads the
// same entries its own way (it loads code only from the hook snapshot, which does not hold this file);
// anything unreadable counts as untrusted.
export function codexTrustsRepository(primary, home = codexHome(process.env)) {
  let text;
  try { text = fs.readFileSync(path.join(home, "config.toml"), "utf8"); } catch { return false; }
  const target = realpathOr(primary);
  let project = null;
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("[")) {
      project = projectTable(trimmed);
      continue;
    }
    if (!project) continue;
    const level = /^trust_level\s*=\s*"([^"]*)"\s*(?:#.*)?$/.exec(trimmed);
    if (level?.[1] === "trusted" && realpathOr(project) === target) return true;
  }
  return false;
}

function approvalsOff(home) {
  let text;
  try { text = fs.readFileSync(path.join(home, "config.toml"), "utf8"); } catch { return false; }
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("[")) return false;
    const match = /^approval_policy\s*=\s*"([^"]*)"/.exec(trimmed);
    if (match) return match[1] === "never";
  }
  return false;
}

function projectTable(header) {
  const match = /^\[\s*projects\.("(?:[^"\\]|\\.)*"|'[^']*')\s*\]\s*(?:#.*)?$/.exec(header);
  if (!match) return null;
  try { return match[1].startsWith("'") ? match[1].slice(1, -1) : JSON.parse(match[1]); } catch { return null; }
}

// `ssh://…`, `git+ssh://…`, or scp-like `[user@]host:path`, which Git reads as SSH when no slash
// comes before the colon. A local path, a Windows drive path, or an HTTPS URL is not SSH.
export function isSshRemote(url) {
  if (typeof url !== "string" || !url) return false;
  if (/^(?:git\+)?ssh:\/\//i.test(url) || /^ssh\+git:\/\//i.test(url)) return true;
  return !/^[a-z][a-z0-9+.-]*:\/\//i.test(url) && !/^[a-z]:[\\/]/i.test(url) && /^(?:[^/\s@]+@)?[^/\s:@]+:/.test(url);
}

function isLocalRemote(url) {
  if (typeof url !== "string" || !url) return false;
  return /^file:/i.test(url) || path.isAbsolute(url) || /^\.\.?\//.test(url);
}

function realpathOr(value) {
  try { return fs.realpathSync(value); } catch { return path.resolve(value); }
}
