import fs from "node:fs";
import path from "node:path";
import { runGitProcess } from "../repositories/git-exec.mjs";
import { GIT_NETWORK_TIMEOUT_MS } from "../repositories/git-remote-operations.mjs";
import { isProtectedBranch } from "./protected-branches.mjs";
import { remoteDefaultBranch } from "./operations.mjs";

// Every path reaches Git literally: pathspec magic such as `:` (the whole tree) or a glob would
// otherwise commit far more than the paths named, past the checks made on each one.
const LITERAL = "--literal-pathspecs";

// `roborepo delivery commit`: commits exactly the named paths on the current feature branch. A
// harness whose sandbox keeps `.git` read-only cannot run a raw `git commit` there without the
// user, so this command is the one an approval hook may run outside the sandbox. It therefore refuses
// every state where a commit could land somewhere it should not or store something other than what
// the agent sees:
//
// - a protected branch (main, master, the remote's default, ROBOREPO_PROTECTED_BRANCHES), the plans
//   branch, or a detached HEAD;
// - a merge, rebase, cherry-pick, or revert in progress, because Git cannot commit part of one;
// - a path outside the checkout, inside its Git folder, or one the credential denylist names;
// - a path whose Git filter is set in the repo's own config: the hardened runner turns such
//   filters off, so the commit would store the unfiltered file.
//
// Changes already staged on other paths stay staged and out of the commit (`git commit --only`).
// The runner skips the repo's own hooks, so the report names each one it skipped and how to run it.

const IN_PROGRESS = [
  ["MERGE_HEAD", "a merge"],
  ["rebase-merge", "a rebase"],
  ["rebase-apply", "a rebase"],
  ["CHERRY_PICK_HEAD", "a cherry-pick"],
  ["REVERT_HEAD", "a revert"],
];
const COMMIT_HOOKS = ["pre-commit", "prepare-commit-msg", "commit-msg", "post-commit"];

// Returns a report for every outcome: `committed`, or `refused` with a reason. `isSecret(absolutePath)`
// says whether the credential denylist names a path.
export async function commitPaths(cwd, { message, paths, isSecret = () => false } = {}) {
  const refuse = (reason, extra = {}) => ({ ok: false, status: "refused", reason, ...extra });
  if (typeof message !== "string" || !message.trim()) return refuse("The commit message is empty");
  if (!Array.isArray(paths) || paths.length === 0) return refuse("Name at least one path to commit after `--`");

  const top = await gitOut(cwd, ["rev-parse", "--show-toplevel"]);
  const gitDir = await gitOut(cwd, ["rev-parse", "--absolute-git-dir"]);
  if (!top || !gitDir) return refuse("This directory is not inside a Git checkout");
  const checkout = fs.realpathSync(top);

  const branch = await gitOut(checkout, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  if (!branch) return refuse("HEAD is detached; check out a feature branch first");
  const protectedReason = await protectedBranchReason(checkout, branch);
  if (protectedReason) return refuse(protectedReason, { branch });

  const running = IN_PROGRESS.find(([marker]) => fs.existsSync(path.join(gitDir, marker)));
  if (running) return refuse(`${running[1][0].toUpperCase()}${running[1].slice(1)} is in progress; Git cannot commit part of it. Finish it with Git (\`roborepo plans sync-base --continue\` finishes a plan's base merge)`, { branch });

  const relative = [];
  for (const raw of paths) {
    const checked = checkoutPath(checkout, cwd, raw);
    if (checked.error) return refuse(checked.error, { branch });
    if (isSecret(checked.absolute)) return refuse(`A path matches the credential denylist (${checked.relative}); it is never committed by this command`, { branch });
    relative.push(checked.relative);
  }
  const unique = [...new Set(relative)];

  // A named folder commits every file under it, so each of those files is checked, added and
  // committed as if named.
  const files = [];
  for (const entry of unique) {
    if (!fs.lstatSync(path.join(checkout, entry), { throwIfNoEntry: false })?.isDirectory()) {
      files.push(entry);
      continue;
    }
    const listed = await runGitProcess(checkout, [LITERAL, "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", entry], { timeoutMs: GIT_NETWORK_TIMEOUT_MS });
    if (!listed.ok) return refuse(`Could not list the files in ${entry}`, { branch });
    files.push(...listed.stdout.split("\0").filter(Boolean));
  }
  const named = [...new Set(files)];
  const secret = files.find((file) => isSecret(path.join(checkout, file)));
  if (secret) return refuse(`A path matches the credential denylist (${secret}); it is never committed by this command`, { branch });

  const filtered = await repoOnlyFilters(checkout, named);
  if (!filtered) return refuse("Could not read Git attributes for these paths", { branch });
  if (filtered.length) return refuse(`These paths use a Git filter set in this repo's own config, which RoboRepo turns off, so the commit would store the unfiltered file: ${filtered.join(", ")}. Commit them with raw \`git commit\`, which the user approves`, { branch });

  // Untracked paths must be known to Git before `--only` can name them; tracked ones, deleted included,
  // are taken from the working tree as they are.
  const untracked = [];
  for (const file of named) {
    const known = await runGitProcess(checkout, [LITERAL, "ls-files", "--error-unmatch", "--", file], { timeoutMs: GIT_NETWORK_TIMEOUT_MS });
    if (!known.ok) untracked.push(file);
  }
  for (const file of untracked) {
    // lstat, so a dangling symlink still counts as present: Git commits the link itself.
    if (!fs.lstatSync(path.join(checkout, file), { throwIfNoEntry: false })) return refuse(`${file} is neither tracked nor present`, { branch });
  }
  if (untracked.length) {
    const added = await runGitProcess(checkout, [LITERAL, "add", "--", ...untracked], { timeoutMs: GIT_NETWORK_TIMEOUT_MS });
    if (!added.ok) {
      // Git can stage some paths and still fail; none of these was staged before, so undo them all.
      await unstage(checkout, untracked);
      return refuse(`git add failed: ${added.stderr.trim() || added.error}`, { branch });
    }
  }

  const committed = await runGitProcess(checkout, [LITERAL, "commit", "--quiet", "--only", "--file=-", "--", ...named], { timeoutMs: GIT_NETWORK_TIMEOUT_MS, input: message, keepAgentGitConfig: true });
  if (!committed.ok) {
    // Leave the index as it was: the paths this command added go back to untracked.
    await unstage(checkout, untracked);
    return refuse(`git commit failed: ${(committed.stderr || committed.stdout).trim() || committed.error}`, { branch });
  }
  const commit = await gitOut(checkout, ["rev-parse", "HEAD"]);
  return { ok: true, status: "committed", branch, commit, paths: unique, skippedHooks: await commitHooks(checkout, gitDir) };
}

async function unstage(checkout, files) {
  if (files.length) await runGitProcess(checkout, [LITERAL, "reset", "--quiet", "--", ...files], { timeoutMs: GIT_NETWORK_TIMEOUT_MS });
}

export function formatCommit(report) {
  if (!report.ok) return `Refused: ${report.reason}`;
  const lines = [`Committed ${report.commit.slice(0, 12)} on ${report.branch}: ${report.paths.join(", ")}`];
  if (report.skippedHooks.length) {
    lines.push(`Skipped this repo's commit hooks: ${report.skippedHooks.join(", ")}. RoboRepo never runs a repo's hooks outside the sandbox; run each inside it before the next commit:`);
    for (const hook of report.skippedHooks) lines.push(`  git hook run ${hook}${hook === "commit-msg" || hook === "prepare-commit-msg" ? " -- <message-file>" : ""}`);
  }
  return lines.join("\n");
}

// The protected-branch rule the push guard uses, checked against the branch's upstream remote and
// origin, as the push guard does. Without a recorded default branch the remote is asked, and a remote
// that cannot answer refuses; a repo with no remote uses the fixed names alone.
async function protectedBranchReason(checkout, branch) {
  const upstream = await gitOut(checkout, ["config", "--get", `branch.${branch}.remote`]);
  const listed = (await gitOut(checkout, ["remote"]))?.split("\n").filter(Boolean) ?? [];
  const remotes = [...new Set([upstream, "origin"].filter((remote) => remote && listed.includes(remote)))];
  for (const remote of remotes.length ? remotes : ["origin"]) {
    const reason = await remoteBranchReason(checkout, branch, remote, listed);
    if (reason) return reason;
  }
  return null;
}

async function remoteBranchReason(checkout, branch, remote, remotes) {
  if (await isProtectedBranch(checkout, branch, remote)) return `Current branch ${branch} is protected; check out a feature branch`;
  if (!remotes.includes(remote)) return null;
  const recorded = await runGitProcess(checkout, ["symbolic-ref", "--quiet", `refs/remotes/${remote}/HEAD`], { timeoutMs: GIT_NETWORK_TIMEOUT_MS });
  if (recorded.ok) return null;
  let defaultBranch;
  try {
    defaultBranch = await remoteDefaultBranch(checkout, remote);
  } catch {
    return `The default branch of ${remote} is not recorded locally and the remote could not be asked, so ${branch} cannot be shown to be a feature branch. Run \`roborepo delivery fetch ${remote}\` where the remote can be reached, or \`git remote set-head ${remote} --auto\``;
  }
  return defaultBranch === branch ? `Current branch ${branch} is the default branch of ${remote}; check out a feature branch` : null;
}

function checkoutPath(checkout, cwd, raw) {
  if (typeof raw !== "string" || !raw || raw.startsWith("-")) return { error: `Expected a path, got ${JSON.stringify(String(raw ?? ""))}` };
  const absolute = path.resolve(cwd, raw);
  // Only the folders above the named path are resolved: that catches a folder symlink out of the
  // checkout, while a named symlink stays the link Git commits, not its target. The nearest existing
  // folder is used because a deleted file's folder may be gone too.
  let existing = path.dirname(absolute);
  while (!fs.existsSync(existing) && path.dirname(existing) !== existing) existing = path.dirname(existing);
  const resolved = path.join(fs.realpathSync(existing), path.relative(existing, absolute));
  const relative = path.relative(checkout, resolved);
  if (!relative) return { error: `${raw} is the whole checkout; name the paths to commit` };
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return { error: `${raw} is outside this checkout` };
  if (relative.split(path.sep)[0] === ".git") return { error: `${raw} is inside the Git folder` };
  return { absolute: resolved, relative: relative.split(path.sep).join("/") };
}

// Paths whose `filter` attribute names a driver configured in local or worktree scope, whether or
// not a global config defines it too.
async function repoOnlyFilters(checkout, files) {
  const attrs = await runGitProcess(checkout, [LITERAL, "check-attr", "-z", "filter", "--", ...files], { timeoutMs: GIT_NETWORK_TIMEOUT_MS });
  // Unknown attributes refuse the commit rather than skip the check.
  if (!attrs.ok) return null;
  const fields = attrs.stdout.split("\0");
  const named = new Map();
  for (let i = 0; i + 2 < fields.length; i += 3) {
    const value = fields[i + 2];
    if (value && value !== "unspecified" && value !== "unset" && value !== "set") named.set(fields[i], value);
  }
  if (!named.size) return [];
  const scoped = await runGitProcess(checkout, ["config", "--show-scope", "-z", "--get-regexp", "^filter\\..+\\.(clean|smudge|process)$"], { timeoutMs: GIT_NETWORK_TIMEOUT_MS });
  const local = new Set();
  const listed = scoped.ok ? scoped.stdout.split("\0") : [];
  for (let i = 0; i + 1 < listed.length; i += 2) {
    const key = listed[i + 1].split("\n")[0];
    const driver = /^filter\.(.+)\.(?:clean|smudge|process)$/.exec(key)?.[1];
    if (!driver) continue;
    if (listed[i] === "local" || listed[i] === "worktree") local.add(driver);
  }
  // The Git runner turns off every driver the repo's own config defines, even one also defined
  // globally, so any such driver would leave the file unfiltered.
  return [...named].filter(([, driver]) => local.has(driver)).map(([file]) => file);
}

// The commit hooks the repo would have run: executables in its hooks folder (core.hooksPath from its
// own config, or the Git folder's `hooks/`).
async function commitHooks(checkout, gitDir) {
  // The runner passes core.hooksPath=/dev/null on its own command line; the repo's value is the last
  // one from a config file.
  const scoped = await gitOut(checkout, ["config", "--show-scope", "-z", "--get-all", "core.hooksPath"]);
  const values = (scoped ?? "").split("\0").reduce((found, field, index, all) => (index % 2 === 0 && field && field !== "command" ? [...found, all[index + 1]] : found), []);
  const configured = values.at(-1) ?? null;
  const commonDir = await gitOut(checkout, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const folder = configured && configured !== "/dev/null" ? path.resolve(checkout, configured) : path.join(commonDir || gitDir, "hooks");
  return COMMIT_HOOKS.filter((hook) => {
    try {
      fs.accessSync(path.join(folder, hook), fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
}

async function gitOut(cwd, args) {
  const result = await runGitProcess(cwd, args, { timeoutMs: GIT_NETWORK_TIMEOUT_MS });
  return result.ok ? result.stdout.trim() : null;
}
