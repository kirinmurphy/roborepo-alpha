// `roborepo delivery move-edits --to <worktree> -- <paths…>`: moves uncommitted edits to named paths
// from this checkout into another linked worktree of the same repo, the step Deliver Finished Work
// takes when an agent's edits landed in the primary checkout. Which paths are the agent's own stays
// the caller's judgment; this command moves exactly the paths it is given.
//
// The stash stack is shared by every worktree and every session, so the entry is found by its unique
// message and applied by its commit id. Git drops only by position, so the drop checks the id Git
// reports and stores back any other entry it removed. The entry is dropped only after a clean apply.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { runGitProcess } from "../repositories/git-exec.mjs";

async function git(cwd, args) {
  const result = await runGitProcess(cwd, args);
  if (!result.ok) throw new Error((result.stderr || result.error || `git ${args[0]} failed`).trim());
  return result.stdout;
}

const realpath = (target) => {
  try {
    return fs.realpathSync(target);
  } catch {
    return null;
  }
};

// The repo's worktrees as `git worktree list --porcelain` names them, the main worktree first.
async function worktrees(cwd) {
  return (await git(cwd, ["worktree", "list", "--porcelain"])).split("\n\n").map((block) => block.split("\n"))
    .map((lines) => ({
      path: lines.find((line) => line.startsWith("worktree "))?.slice("worktree ".length),
      bare: lines.includes("bare"),
    }))
    .filter((entry) => entry.path);
}

// Each path relative to the checkout's top, refused when it leaves the checkout.
function repoPaths(top, cwd, paths) {
  return paths.map((given) => {
    const relative = path.relative(top, path.resolve(cwd, given));
    if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) {
      throw new Error(`Path ${JSON.stringify(given)} is not inside this checkout`);
    }
    return relative.split(path.sep).join("/");
  });
}

const changedPaths = async (cwd, paths) => (await git(cwd, ["status", "--porcelain=v1", "--untracked-files=all", "--", ...paths.map((entry) => `:(literal)${entry}`)])).trim();

// `beforeDrop` lets a check push another entry between the lookup and the drop, and `stackGit` lets it
// stand in for the drop and the store-back, so the paths for a failed store and an unreadable drop run.
// `blockedWrites` gets the folders the move writes besides this checkout and its Git folder, and says
// whether a sandbox would stop the move; it runs before the stash, so a blocked move changes nothing.
export async function moveEdits(cwd, { to, paths, now = Date.now, beforeDrop = async () => {}, stackGit = git, blockedWrites = async () => false }) {
  if (!to) throw new Error("Expected --to <worktree>");
  if (!Array.isArray(paths) || paths.length === 0) throw new Error("Expected at least one path after --");
  const top = (await git(cwd, ["rev-parse", "--show-toplevel"])).trim();
  // Git prints the top with links resolved, so the working folder is compared the same way.
  const named = repoPaths(top, realpath(cwd) ?? cwd, paths);

  const list = await worktrees(cwd);
  const destination = realpath(path.resolve(cwd, to));
  const linked = list.slice(1).filter((entry) => !entry.bare).map((entry) => realpath(entry.path));
  if (!destination || !linked.includes(destination)) throw new Error(`${to} is not a linked worktree of this repo; list them with \`git worktree list\``);
  if (destination === realpath(top)) throw new Error(`${to} is this checkout; name the worktree the edits go to`);

  for (const entry of named) {
    if (!(await changedPaths(top, [entry]))) throw new Error(`${entry} has no uncommitted changes here; name only paths that hold the edits to move`);
  }
  const busy = [];
  for (const entry of named) if (await changedPaths(destination, [entry])) busy.push(entry);
  if (busy.length > 0) throw new Error(`The target worktree already has uncommitted changes to ${busy.join(", ")}; commit or move them there first`);
  // `git stash push -- <paths>` still records every staged change, so a staged file outside the named
  // paths would ride along into the target.
  const stagedElsewhere = (await git(top, ["diff", "--cached", "--name-only", "--", ".", ...named.map((entry) => `:(exclude,literal)${entry}`)])).trim();
  if (stagedElsewhere) throw new Error(`This checkout has staged changes outside the named paths (${stagedElsewhere.split("\n").join(", ")}); a stash would carry them too, so unstage them (\`git restore --staged <path>\`) or name them`);

  const destinationGit = (await git(destination, ["rev-parse", "--absolute-git-dir"])).trim();
  if (await blockedWrites([destination, destinationGit])) return { ok: false, status: "sandbox-blocked" };

  const tag = `roborepo-move-edits-${now()}-${crypto.randomBytes(4).toString("hex")}`;
  await git(top, ["stash", "push", "--include-untracked", "-m", tag, "--", ...named.map((entry) => `:(literal)${entry}`)]);
  const stash = await findStash(top, tag);
  if (!stash) throw new Error(`git stash reported no entry for ${tag}; nothing was moved`);

  const applied = await runGitProcess(destination, ["stash", "apply", stash.oid]);
  if (!applied.ok) {
    // A conflicting apply leaves conflict markers in the target; one Git refuses outright (an untracked
    // file that would overwrite a committed one) leaves the target as it was.
    const unmerged = (await runGitProcess(destination, ["diff", "--name-only", "--diff-filter=U"])).stdout?.trim() ?? "";
    const keep = `The original edits stay in stash entry ${stash.oid} ("${tag}")`;
    const drop = "drop that entry with `git stash drop`, naming its current `stash@{n}` from `git stash list`";
    return {
      ok: false, status: "apply-failed", stash: { oid: stash.oid, message: tag }, from: top, to: destination, paths: named,
      reason: unmerged
        ? `The edits did not apply cleanly in ${destination}: ${unmerged.split("\n").join(", ")} hold conflict markers there; resolve them in that worktree. Other edits may not have applied at all. ${keep}: once the target is resolved, compare it with \`git stash show --include-untracked ${stash.oid}\` and recover anything missing, then ${drop}`
        : `The edits did not apply in ${destination}, or applied only in part. ${keep}: recover what is missing there with \`git stash apply ${stash.oid}\` once the cause below is fixed, then ${drop}`,
      detail: (applied.stderr || applied.error || "").trim(),
    };
  }
  // The entry's position can change between the push and now; re-find it by its id before dropping.
  // Git can drop only by position, so another session's push can still slip in between the lookup and
  // the drop. Git prints the id it dropped: when that is another entry, store it back with its message.
  const current = await findStash(top, tag);
  if (current?.oid === stash.oid) {
    await beforeDrop();
    // Each entry's label as `git stash list` shows it, read just before the drop, so an entry stored
    // back keeps its label. One pushed after this read falls back to its commit subject, which is the
    // label for any entry `git stash push` made, but not for one stored with `git stash store -m`.
    const labels = new Map((await git(top, ["stash", "list", "--format=%H %gs"])).split("\n").filter(Boolean)
      .map((line) => [line.slice(0, line.indexOf(" ")), line.slice(line.indexOf(" ") + 1)]));
    const reported = (await stackGit(top, ["stash", "drop", current.ref])).match(/\(([0-9a-f]{40,64})\)/)?.[1];
    const keptOwn = `stash entry ${stash.oid} ("${tag}") is still on the stack. Drop it with \`git stash drop\`, naming its current \`stash@{n}\` from \`git stash list\``;
    // When Git's output names no id, the entries listed before the drop and missing after it are the
    // ones gone: the drop's own, plus any another session dropped or popped meanwhile. An entry pushed
    // after that list was read is not in it, so the drop may have taken one this comparison cannot see.
    const unseen = "An entry pushed just before the drop would not show here; look for one with `git fsck --unreachable | grep commit`";
    let dropped = reported;
    if (!dropped) {
      const after = new Set((await git(top, ["stash", "list", "--format=%H"])).split("\n").filter(Boolean));
      const gone = [...labels.keys()].filter((oid) => !after.has(oid) && oid !== stash.oid);
      const restores = gone.map((oid) => `\`git stash store -m ${shellQuote(labels.get(oid))} ${oid}\``).join("; ");
      const left = gone.length ? `These entries left the stack meanwhile; restore any that was not dropped on purpose: ${restores}. ` : "";
      // The own entry gone means the drop took it; anything else gone went another way.
      if (!after.has(stash.oid)) {
        return gone.length ? { ok: true, status: "moved", from: top, to: destination, paths: named, warning: left.trim() } : { ok: true, status: "moved", from: top, to: destination, paths: named };
      }
      return {
        ok: true, status: "moved", from: top, to: destination, paths: named,
        warning: `Git did not say which stash entry it dropped, and ${keptOwn}. ${left}${unseen}`,
      };
    }
    if (dropped && dropped !== stash.oid) {
      const message = labels.get(dropped) ?? (await git(top, ["log", "-1", "--format=%s", dropped])).trim();
      try {
        await stackGit(top, ["stash", "store", "-m", message, dropped]);
      } catch (error) {
        throw new Error(`The edits moved to ${destination}, but the drop removed another stash entry, ${dropped} ("${message}"), and storing it back failed: ${error.message}. Restore it with \`git stash store -m ${shellQuote(message)} ${dropped}\`; then ${keptOwn}`);
      }
      return {
        ok: true, status: "moved", from: top, to: destination, paths: named,
        warning: `Another stash entry moved into place before the drop; it was stored back, so ${keptOwn}`,
      };
    }
  }
  return { ok: true, status: "moved", from: top, to: destination, paths: named };
}

const shellQuote = (text) => `'${text.replaceAll("'", "'\\''")}'`;

async function findStash(cwd, tag) {
  const lines = (await git(cwd, ["stash", "list", "--format=%H %gd %gs"])).split("\n").filter(Boolean);
  for (const line of lines) {
    const [oid, ref, ...subject] = line.split(" ");
    if (subject.join(" ").endsWith(`: ${tag}`)) return { oid, ref };
  }
  return null;
}

export function formatMoveEdits(report) {
  if (report.ok) return [`Moved edits to ${report.paths.length} path${report.paths.length === 1 ? "" : "s"} into ${report.to}:\n${report.paths.map((entry) => `  ${entry}`).join("\n")}`, report.warning].filter(Boolean).join("\n");
  return [report.reason, report.detail].filter(Boolean).join("\n");
}
