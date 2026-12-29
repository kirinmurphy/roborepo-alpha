import os from "node:os";
import path from "node:path";
import { listHarnessProviders } from "../harnesses/registry.mjs";
import { resolveBehaviors } from "../harnesses/permissions-render.mjs";
import { runGitProcessSync } from "../../modules/repositories/git-exec.mjs";
import { gitWritePaths, unwritablePaths } from "../../modules/repositories/sandbox-access.mjs";
import { loadPermissionManifest, readPermissionOverrides } from "./permissions-render.mjs";

// Checks a guarded command can do what it is about to do before it changes anything, and otherwise
// stops it with one message: which repo, what was blocked, and the smallest next step. The write
// check runs for every caller; the remote checks and the advice come from the harness that runs the
// command, found by the environment variable its provider names (adapters.sandbox). With no harness
// match the advice is generic.

export const SANDBOX_BLOCKED = "SANDBOX_BLOCKED";

// One word the Codex approval hook accepts (its BARE_WORDS test, word by word).
const HOOK_WORD = /^(?:~\/)?[A-Za-z0-9_./:@%+=-]+$/;

// Null when the command may go ahead; otherwise the block, for formatSandboxBlock or sandboxBlockJson.
// `git` asks for the Git paths gitWritePaths names ({ worktrees, index }), `paths` adds others, and
// `remote` names the remote the command fetches from; `push` says it also pushes there.
export function sandboxPreflight({ cwd = process.cwd(), commandWords, git = null, paths = [], remote = null, push = false, hookApproved: callerApproved = true, env = process.env } = {}) {
  // The hook approves only plain words, so a command that needs quoting is never promised approval.
  const hookApproved = callerApproved && commandWords.every((word) => HOOK_WORD.test(word));
  // A command that contacts a remote fetches, which writes FETCH_HEAD in the checkout's Git folder.
  const gitPaths = git ? gitWritePaths(cwd, remote ? { ...git, index: true } : git) : null;
  const primary = gitPaths ? path.dirname(gitPaths.commonDir) : null;
  const harness = activeSandboxHarness(env);
  const block = (kind, blocked, direction = null) => {
    const command = ["roborepo", ...commandWords].map(shellWord).join(" ");
    const advice = harness?.adapters.sandbox.advice({ kind, primary, commandWords: ["roborepo", ...commandWords], command, hookApproved, env })
      ?? genericAdvice(kind, command);
    return { code: SANDBOX_BLOCKED, kind, harness: harness?.manifest.displayName ?? null, repo: primary ? { name: path.basename(primary), path: primary } : null, blocked, direction, next: advice };
  };
  // The remote first: an escalated rerun cannot fix an unreachable remote, so the agent is not sent
  // to escalate when the user has to act anyway.
  if (remote && harness && gitPaths) {
    const hidden = secretsHidden();
    for (const { remoteUrl, direction } of remoteAddresses(cwd, remote, { push })) {
      const found = harness.adapters.sandbox.remoteBlock({ remoteUrl, env, secretsHidden: hidden });
      if (found) return block(found.kind, [], direction);
    }
  }
  const blocked = unwritablePaths([...(gitPaths?.paths ?? []), ...paths]);
  if (blocked.length) return block("write", blocked);
  return null;
}

// One argument as a POSIX shell reads it, so a shown command can be copied as it is.
function shellWord(word) {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(word) ? word : `'${String(word).replaceAll("'", "'\\''")}'`;
}

export function formatSandboxBlock(block) {
  const lines = [`Blocked by the ${block.harness ? `${block.harness} ` : ""}sandbox. Nothing was changed.`];
  if (block.repo) lines.push(`Repo:     ${block.repo.name} (${homeRelative(block.repo.path)})`);
  if (block.blocked.length) lines.push(`Blocked:  ${block.blocked.map((item) => homeRelative(relativeToRepo(item, block.repo?.path))).join(", ")}`);
  else lines.push(`Blocked:  ${block.kind === "ssh" ? `the remote${block.direction === "push" ? "'s push address" : ""}, which uses SSH` : "the network"}`);
  lines.push(`Next:     ${block.next.actor === "agent" ? "Agent" : "User"}: ${block.next.text}`);
  return lines.join("\n");
}

// The block as a JSON error: one stable code, the same facts as the text.
export function sandboxBlockJson(block) {
  return { code: SANDBOX_BLOCKED, message: formatSandboxBlock(block).split("\n")[0], kind: block.kind, harness: block.harness, repo: block.repo, blocked: block.blocked, next: block.next };
}

// Whether the command runs under a harness whose provider names its commands' environment variable.
export function sandboxHarnessRunning(env = process.env) {
  return activeSandboxHarness(env) !== null;
}

function activeSandboxHarness(env) {
  return listHarnessProviders().find((provider) => {
    const sandbox = provider.adapters.sandbox;
    if (typeof sandbox?.commandEnvironment !== "function") return false;
    const name = sandbox.commandEnvironment();
    return Boolean(name && env[name]);
  }) ?? null;
}

function genericAdvice(kind, command) {
  if (kind === "write") return { actor: "user", text: `Run \`${command}\` outside the sandbox, or fix the ownership or permissions of the folders listed.` };
  return { actor: "user", text: `Run \`${command}\` where it can reach the remote.` };
}

// Whether RoboRepo's credential rules hide ~/.ssh from sandboxed commands.
function secretsHidden() {
  try {
    const secrets = resolveBehaviors(loadPermissionManifest(), readPermissionOverrides().behaviors).find((behavior) => behavior.id === "read-secrets");
    return secrets?.bucket === "deny";
  } catch {
    return true;
  }
}

// Every address the command contacts: the one Git fetches from (the first configured), then, with
// `push`, each one it pushes to. `keepAgentGitConfig` matches the fetches and pushes themselves, so an
// SSH remote that the agent identity routes over HTTPS is judged as HTTPS. Empty for an unknown
// remote, which the command reports itself. Addresses can carry a token: never print one.
function remoteAddresses(cwd, remote, { push }) {
  const read = (direction, ...flags) => {
    const result = runGitProcessSync(cwd, ["remote", "get-url", ...flags, "--", remote], { keepAgentGitConfig: true });
    return result.ok ? result.stdout.split("\n").filter(Boolean).map((remoteUrl) => ({ remoteUrl, direction })) : [];
  };
  return [...read("fetch"), ...(push ? read("push", "--push", "--all") : [])];
}

function relativeToRepo(target, primary) {
  if (!primary) return target;
  const relative = path.relative(primary, target);
  return relative && !relative.startsWith("..") && !path.isAbsolute(relative) ? relative : target;
}

function homeRelative(target) {
  const home = os.homedir();
  return target === home ? "~" : target.startsWith(`${home}${path.sep}`) ? `~/${target.slice(home.length + 1)}` : target;
}
