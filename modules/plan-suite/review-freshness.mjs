// Review completion describes checked implementation; it never supplies human approval.
import { parsePlanMarkdown } from "./index.mjs";
import { unexplainedNotTested } from "./lifecycle-policy.mjs";
import { git } from "./plan-git.mjs";

const FULL_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

// `onBranch` says `tip` is a feature branch rather than the base branch itself; only then can a
// merge of base be told apart from the branch's own work (see authoredSince).
export function reviewFreshness({ primary, markdown, tip, base, workingPath = primary, available = true, onBranch = false }) {
  const parsed = parsePlanMarkdown(markdown);
  const result = parsed.review.result;
  const verdict = (state, reason, details = {}) => ({ state, reason, result, ...details });
  if (!available || !tip) return verdict("unavailable", "the implementation branch cannot be resolved");
  if (!result) return verdict("missing", "the plan has no `### Result` record under `## Review`");
  if (result.status !== "complete") return verdict("incomplete", `the recorded review status is ${result.status || "empty"}`);
  if (parsed.review.findings.open || parsed.notTested.unchecked) {
    return verdict("incomplete", "review findings or required manual checks remain open");
  }
  // Open entries are refused above, so what remains is an entry checked off with no evidence: nobody
  // can tell from the plan that the check was ever made, and approval must not rest on it.
  if (unexplainedNotTested(parsed.notTested.entries).length) {
    return verdict("incomplete", "a checked Not tested entry records no evidence");
  }
  const status = git(workingPath, ["status", "--porcelain=v1", "--untracked-files=all"]);
  const dirty = git(workingPath, ["diff", "--name-only", "HEAD"]);
  const untracked = git(workingPath, ["ls-files", "--others", "--exclude-standard"]);
  // Diff can silently list unreadable files as changed; status reports the access errors even
  // when it exits zero. Require both views to be reliable before treating paths as edits.
  if ([status, dirty, untracked].some((result) => !result.ok || result.stderr)) {
    return verdict("unavailable", "Git could not reliably check working implementation changes", {
      diagnostics: [status.stderr, dirty.stderr, untracked.stderr].filter(Boolean),
    });
  }
  const pending = [...new Set(`${dirty.stdout}\n${untracked.stdout}`.split("\n").filter(Boolean))];
  if (pending.length) return verdict("incomplete", "uncommitted implementation changes remain", { changedPaths: pending });
  for (const [name, commit] of [["reviewed implementation", result.commit], ["base", result.baseCommit]]) {
    if (!FULL_SHA.test(commit) || !git(primary, ["cat-file", "-e", `${commit}^{commit}`]).ok) {
      return verdict("invalid", `the ${name} commit is not a resolvable full commit id`);
    }
  }
  const since = implementationSince({ primary, from: result.commit, tip, base, onBranch });
  if (since.failure) return verdict("unavailable", `the reviewed implementation could not be compared with the current tip: ${since.failure}`);
  const walked = { authoredCommits: since.authored, overlapPaths: since.overlapPaths };
  if (since.paths.length) {
    const reason = since.offChain ? "the reviewed commit is no longer on the branch's first-parent history" : "implementation changed since review";
    return verdict("stale", reason, { changedPaths: since.paths, ...walked });
  }
  const baseChanged = changedPaths(primary, result.baseCommit, base);
  if (!baseChanged) return verdict("unavailable", "the reviewed base could not be compared with the current base");
  // Base reached the branch, so every base change since review arrived through the clean merges
  // the walk accepted. Only a feature branch can say this: on base the check is trivially true.
  const baseMerged = onBranch && git(primary, ["merge-base", "--is-ancestor", base, tip]).ok;
  // The branch took in base commits newer than the reviewed base, yet the current base is not in
  // it: base moved again, possibly reverting what was merged, so an empty `baseChangedPaths` no
  // longer means the branch matches base.
  let baseOutgrown = false;
  if (onBranch && !baseMerged) {
    const incorporated = git(primary, ["merge-base", base, tip]);
    if (!incorporated.ok) return verdict("unavailable", "the base merged into the branch could not be resolved");
    baseOutgrown = !git(primary, ["merge-base", "--is-ancestor", incorporated.stdout, result.baseCommit]).ok;
  }
  return verdict("fresh", null, { baseChangedPaths: baseChanged, baseMerged, baseOutgrown, ...walked });
}

// The implementation a reviewer has not seen between `from` and `tip`, as
// { authored, paths, overlapPaths, offChain }, or { failure } naming why Git cannot compute it. On
// a feature branch it is what authoredSince finds; on base every merge has a base parent, so the
// plain diff stays the rule there.
export function implementationSince({ primary, from, tip, base, onBranch }) {
  if (onBranch) return authoredSince({ primary, from, tip, base });
  const paths = changedPaths(primary, from, tip);
  return paths ? { authored: [], paths, overlapPaths: [], offChain: false } : { failure: `git diff ${from} ${tip} failed` };
}

// Walks the first-parent commits after `from` up to `tip`. A clean base merge (a two-parent merge
// whose second parent is on `base` and whose tree is exactly what `git merge-tree` produces for its
// parents) adds nothing a person wrote; every other commit is authored, and contributes the paths
// it changed. `overlapPaths` are the files a clean merge changed that the branch had also changed
// against the merge base, which a scoped Validator pass reads.
//
// `offChain` marks a tip whose first-parent history no longer contains `from` (a reset or force
// push): the approved code may be gone, so every path that differs from `from` is reported.
function authoredSince({ primary, from, tip, base }) {
  // Only the commits after `from` are listed, never the branch's whole history, which can outgrow
  // the output buffer. `from` is on the tip's first-parent chain exactly when the oldest of them has
  // `from` as its first parent (or, with none listed, when `from` is the tip itself).
  const listed = git(primary, ["rev-list", "--first-parent", "--reverse", `${from}..${tip}`]);
  if (!listed.ok) return { failure: `git rev-list ${from}..${tip} failed` };
  const commits = listed.stdout.split("\n").filter(Boolean);
  // A root commit has no first parent, so a history unrelated to `from` reads as off the chain.
  const oldest = commits.length ? git(primary, ["rev-parse", "--verify", "-q", `${commits[0]}^1`]) : null;
  const tipCommit = commits.length ? null : git(primary, ["rev-parse", "--verify", "-q", `${tip}^{commit}`]);
  const onChain = oldest ? oldest.ok && oldest.stdout === from : tipCommit.stdout === from;
  if (!onChain) {
    const paths = changedPaths(primary, from, tip);
    return paths ? { authored: [], paths, overlapPaths: [], offChain: true } : { failure: `git diff ${from} ${tip} failed` };
  }
  const authored = [];
  const overlap = new Set();
  for (const commit of commits) {
    const judged = judgeCommit(primary, commit, base);
    if (judged.failure) return judged;
    if (judged.clean) judged.overlapPaths.forEach((file) => overlap.add(file));
    else if (judged.paths.length) authored.push({ commit, paths: judged.paths });
  }
  const paths = [...new Set(authored.flatMap((item) => item.paths))].sort();
  return { authored, paths, overlapPaths: [...overlap].sort(), offChain: false };
}

// One first-parent commit: { clean: true, overlapPaths } for a clean base merge, { clean: false,
// paths } for authored work, or { failure } when Git cannot say. Every commit the walk visits comes
// after `from`, so it has a first parent.
function judgeCommit(primary, commit, base) {
  const failed = (what) => ({ failure: `git ${what} failed for ${commit}` });
  const line = git(primary, ["rev-list", "--parents", "-n", "1", commit]);
  if (!line.ok) return failed("rev-list --parents");
  const [, first, second, ...more] = line.stdout.split(" ");
  if (!second || more.length || !git(primary, ["merge-base", "--is-ancestor", second, base]).ok) {
    const paths = changedPaths(primary, first, commit);
    return paths ? { clean: false, paths } : failed("diff");
  }

  // Exit 1 is a conflict. Modify/delete, rename, and binary conflicts leave no markers, so a
  // resolution that kept Git's default tree is still a resolution someone chose. The replay pins
  // the settings that decide whether a directory rename conflicts, so a setting changed since the
  // sync cannot turn a conflict someone resolved into a clean replay.
  const merged = git(primary, ["-c", "merge.directoryRenames=conflict", "-c", "merge.renames=true",
    "merge-tree", "--write-tree", "--name-only", "--no-messages", first, second]);
  if (merged.status !== 0 && merged.status !== 1) {
    // Git before 2.38 rejects `--write-tree` as a usage error (exit 129); other exits are real failures.
    const tooOld = merged.status === 129 || /write-tree/.test(merged.stderr);
    const detail = merged.stderr ? `: ${merged.stderr.split("\n")[0]}` : ` (exit ${merged.status ?? "timeout"})`;
    return { failure: `git merge-tree --write-tree failed for ${commit}${tooOld ? " (Git 2.38 or later is required)" : ""}${detail}` };
  }
  const [autoTree, ...conflicted] = merged.stdout.split("\n").filter(Boolean);
  // Clean means the committed tree is the automatic tree itself, not merely a diff that lists
  // nothing: diff settings can hide a change (a submodule update under diff.ignoreSubmodules).
  const ownTree = git(primary, ["rev-parse", "--verify", "-q", `${commit}^{tree}`]);
  if (!ownTree.ok) return failed("rev-parse of the merge's tree");
  const resolved = ownTree.stdout === autoTree ? [] : changedPaths(primary, autoTree, commit);
  if (!resolved) return failed("diff against the automatic merge");
  if (merged.status === 1 || ownTree.stdout !== autoTree) {
    return { clean: false, paths: [...new Set([...conflicted, ...resolved])].sort() };
  }
  const brought = renamedPaths(primary, first, commit);
  const mergeBase = git(primary, ["merge-base", first, second]).stdout;
  const branchOwn = mergeBase ? changedPaths(primary, mergeBase, first) : null;
  if (!brought || !branchOwn) return failed("diff for the overlap with the branch's own work");
  const own = new Set(branchOwn);
  // A base rename of a file the branch edited overlaps through its old name; the Validator reads
  // the file where it now lives.
  const overlap = brought.filter((item) => item.sources.some((file) => own.has(file))).map((item) => item.path);
  return { clean: true, overlapPaths: [...new Set(overlap)].sort() };
}

// Both sides of a rename are listed, and submodule changes are never hidden, so a path someone
// must look at again cannot drop out of the list.
function changedPaths(primary, from, to) {
  const result = git(primary, ["diff", "--name-only", "--no-renames", "--ignore-submodules=none", from, to]);
  return result.ok ? result.stdout.split("\n").filter(Boolean) : null;
}

// The paths that differ, each as { path, sources }: `path` is where the file is in `to`, and
// `sources` also holds the name a rename moved it from.
function renamedPaths(primary, from, to) {
  const result = git(primary, ["diff", "--name-status", "-M", "--ignore-submodules=none", "-z", from, to]);
  if (!result.ok) return null;
  const fields = result.raw.split("\0").filter(Boolean);
  const items = [];
  for (let i = 0; i < fields.length;) {
    const status = fields[i++];
    if (/^[RC]/.test(status)) {
      const [source, target] = [fields[i++], fields[i++]];
      items.push({ path: target, sources: [source, target] });
    } else {
      const file = fields[i++];
      items.push({ path: file, sources: [file] });
    }
  }
  return items;
}
