#!/usr/bin/env node
// `roborepo delivery move-edits`: edits to the named paths move into a linked worktree of the same
// repo and leave the source; nothing else moves. The stash entry is dropped only after a clean apply,
// a failed apply keeps it and names it, and another session's stash entries are never touched.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { formatMoveEdits, moveEdits } from "../../modules/delivery/move-edits.mjs";
import { isolateGitConfig } from "./lib/git-config.mjs";

const IDENTITY = ["-c", "user.name=Test", "-c", "user.email=test@example.com"];
function git(cwd, ...args) {
  const result = spawnSync("git", [...IDENTITY, ...args], { cwd, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}
const read = (file) => fs.readFileSync(file, "utf8");
const stashes = (cwd) => git(cwd, "stash", "list", "--format=%gs").split("\n").filter(Boolean);

const root = fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-move-edits-"));
isolateGitConfig(root);
try {
  let count = 0;
  // A primary checkout with two committed files and a linked worktree on a feature branch.
  const scene = () => {
    count += 1;
    const main = path.join(root, `repo-${count}`);
    const linked = path.join(root, `linked-${count}`);
    git(root, "init", "-q", "-b", "main", main);
    fs.writeFileSync(path.join(main, "a.txt"), "a\n");
    fs.writeFileSync(path.join(main, "keep.txt"), "keep\n");
    git(main, "add", ".");
    git(main, "commit", "-q", "-m", "Base");
    git(main, "worktree", "add", "-q", "-b", "feature", linked);
    return { main, linked };
  };

  const { main, linked } = scene();
  fs.writeFileSync(path.join(main, "a.txt"), "a changed\n");
  fs.mkdirSync(path.join(main, "new"));
  fs.writeFileSync(path.join(main, "new", "b.txt"), "b\n");
  fs.writeFileSync(path.join(main, "keep.txt"), "someone else's edit\n");
  git(main, "stash", "push", "-q", "-m", "another session's entry", "--", "keep.txt");
  fs.writeFileSync(path.join(main, "keep.txt"), "someone else's edit\n");
  const report = await moveEdits(main, { to: linked, paths: ["a.txt", "new/b.txt"] });
  assert.deepEqual([report.ok, report.status, report.paths], [true, "moved", ["a.txt", "new/b.txt"]]);
  assert.deepEqual([read(path.join(linked, "a.txt")), read(path.join(linked, "new", "b.txt"))], ["a changed\n", "b\n"], "the edits arrive in the target");
  assert.equal(read(path.join(main, "a.txt")), "a\n", "a moved edit leaves the source");
  assert.ok(!fs.existsSync(path.join(main, "new", "b.txt")), "a moved new file leaves the source");
  assert.equal(read(path.join(main, "keep.txt")), "someone else's edit\n", "an edit to a path not named stays put");
  assert.deepEqual(stashes(main), ["On main: another session's entry"], "the move's entry is dropped, and another session's is kept");
  const fromSubfolder = scene();
  fs.writeFileSync(path.join(fromSubfolder.main, "a.txt"), "from below\n");
  fs.mkdirSync(path.join(fromSubfolder.main, "sub"));
  assert.equal((await moveEdits(path.join(fromSubfolder.main, "sub"), { to: fromSubfolder.linked, paths: ["../a.txt"] })).paths[0], "a.txt",
    "paths are read from the working folder");
  console.log("✓ Edits to the named paths move into the linked worktree and leave the source; other edits and stash entries stay.");

  // Another session pushes an entry after the lookup and before the drop, so the saved position now
  // names that entry. The move must not lose it.
  const raced = scene();
  fs.writeFileSync(path.join(raced.main, "a.txt"), "raced\n");
  const racedReport = await moveEdits(raced.main, {
    to: raced.linked, paths: ["a.txt"],
    beforeDrop: async () => {
      fs.writeFileSync(path.join(raced.main, "keep.txt"), "late entry\n");
      git(raced.main, "stash", "push", "-q", "-m", "a late session's entry", "--", "keep.txt");
    },
  });
  assert.equal(racedReport.ok, true, "the edits still moved");
  assert.equal(read(path.join(raced.linked, "a.txt")), "raced\n");
  const left = stashes(raced.main);
  assert.ok(left.includes("On main: a late session's entry"), "the other session's entry is stored back, with its message");
  assert.equal(left.length, 2, "the move's own entry stays for the agent to drop");
  assert.ok(left.some((entry) => /: roborepo-move-edits-\d+-[0-9a-f]{8}$/.test(entry)), "the entry left is the move's own");
  assert.match(formatMoveEdits(racedReport), /stored back, so stash entry [0-9a-f]{40} .* is still on the stack/, "the report says the move's entry was kept");
  // A label set with `git stash store -m` differs from the commit's subject; the stored-back entry keeps it.
  const relabeled = scene();
  fs.writeFileSync(path.join(relabeled.main, "a.txt"), "relabeled\n");
  await moveEdits(relabeled.main, {
    to: relabeled.linked, paths: ["a.txt"],
    beforeDrop: async () => {
      fs.writeFileSync(path.join(relabeled.main, "keep.txt"), "labeled entry\n");
      const created = git(relabeled.main, "stash", "create").trim();
      git(relabeled.main, "checkout", "-q", "--", "keep.txt");
      git(relabeled.main, "stash", "store", "-m", "custom label", created);
    },
  });
  assert.ok(stashes(relabeled.main).includes("custom label"), "a stored-back entry keeps the label `git stash list` showed");
  console.log("✓ A stash push that lands between the lookup and the drop loses no other session's entry.");

  // The drop and the store-back through a stand-in: the real Git command, with its output or result changed.
  const realStack = async (cwd, args) => git(cwd, ...args);
  const latePush = (main) => async () => {
    fs.writeFileSync(path.join(main, "keep.txt"), "late entry\n");
    git(main, "stash", "push", "-q", "-m", "it's $HOME", "--", "keep.txt");
  };
  // Storing back fails: the error names the dropped entry and a restore command that can be pasted.
  const failedStore = scene();
  fs.writeFileSync(path.join(failedStore.main, "a.txt"), "moved\n");
  const storeError = await moveEdits(failedStore.main, {
    to: failedStore.linked, paths: ["a.txt"], beforeDrop: latePush(failedStore.main),
    stackGit: async (cwd, args) => {
      if (args[1] === "store") throw new Error("could not write the stash ref");
      return realStack(cwd, args);
    },
  }).then(() => null, (error) => error.message);
  assert.match(storeError ?? "", /^The edits moved to .*, but the drop removed another stash entry, ([0-9a-f]{40}) \("On main: it's \$HOME"\), and storing it back failed: could not write the stash ref\. Restore it with `git stash store -m 'On main: it'\\''s \$HOME' \1`/,
    "a failed store-back names the entry, its label, and a quoted restore command");
  const restore = storeError.match(/`(git stash store [^`]+)`/)[1];
  assert.equal(spawnSync("sh", ["-c", restore], { cwd: failedStore.main }).status, 0, "the printed restore command runs");
  assert.ok(stashes(failedStore.main).includes("On main: it's $HOME"), "the printed restore command brings the entry back with its label");
  // Git's drop output cannot be read: with the move's own entry still listed, the report says another may be gone.
  const unread = scene();
  fs.writeFileSync(path.join(unread.main, "a.txt"), "moved\n");
  const unreadReport = await moveEdits(unread.main, {
    to: unread.linked, paths: ["a.txt"], beforeDrop: latePush(unread.main),
    stackGit: async (cwd, args) => {
      await realStack(cwd, args);
      return "";
    },
  });
  assert.equal(unreadReport.ok, true);
  const unreadWarning = formatMoveEdits(unreadReport);
  // The entry gone may have been popped by its own session, so it is named, not stored back.
  assert.match(unreadWarning, /Git did not say which stash entry it dropped, and stash entry [0-9a-f]{40} .* is still on the stack\..* These entries left the stack meanwhile.*git fsck --unreachable/,
    "with Git's output unreadable, the entry that left the stack is named, with the hint for one this cannot see");
  const unreadRestore = unreadWarning.match(/`(git stash store -m [^`]+)`/)[1];
  assert.equal(spawnSync("sh", ["-c", unreadRestore], { cwd: unread.main }).status, 0, unreadRestore);
  assert.ok(stashes(unread.main).includes("On main: it's $HOME"), "the printed command brings the other session's entry back, with its label");
  // An entry pushed after the list was read, and dropped in place of the move's own: the comparison cannot
  // see it, so the report says so instead of claiming nothing else left.
  const unseen = scene();
  fs.writeFileSync(path.join(unseen.main, "a.txt"), "moved\n");
  const unseenReport = await moveEdits(unseen.main, {
    to: unseen.linked, paths: ["a.txt"],
    stackGit: async (cwd, args) => {
      if (args[1] === "drop") await latePush(unseen.main)();
      await realStack(cwd, args);
      return "";
    },
  });
  assert.doesNotMatch(formatMoveEdits(unseenReport), /These entries left/);
  assert.match(formatMoveEdits(unseenReport), /An entry pushed just before the drop would not show here; look for one with `git fsck --unreachable \| grep commit`/,
    "an entry the comparison could not see is pointed to, not denied");
  // The drop took the move's own entry, and Git's output is unreadable: nothing else left, so no warning.
  const ownGone = scene();
  fs.writeFileSync(path.join(ownGone.main, "a.txt"), "moved\n");
  const ownGoneReport = await moveEdits(ownGone.main, {
    to: ownGone.linked, paths: ["a.txt"],
    stackGit: async (cwd, args) => {
      await realStack(cwd, args);
      return "";
    },
  });
  assert.deepEqual([ownGoneReport.ok, ownGoneReport.warning, stashes(ownGone.main)], [true, undefined, []], "a clean drop of its own entry reports plain success");
  // Its own entry went, and another session popped an older entry meanwhile: that one is named with a
  // restore command, in case it was not popped on purpose.
  const ownAndOther = scene();
  fs.writeFileSync(path.join(ownAndOther.main, "keep.txt"), "older entry\n");
  git(ownAndOther.main, "stash", "push", "-q", "-m", "an older entry", "--", "keep.txt");
  fs.writeFileSync(path.join(ownAndOther.main, "a.txt"), "moved\n");
  const ownAndOtherReport = await moveEdits(ownAndOther.main, {
    to: ownAndOther.linked, paths: ["a.txt"],
    stackGit: async (cwd, args) => {
      await realStack(cwd, args);
      if (args[1] === "drop") await realStack(cwd, ["stash", "drop", "stash@{0}"]);
      return "";
    },
  });
  const ownAndOtherCommands = [...(ownAndOtherReport.warning ?? "").matchAll(/`(git stash store -m [^`]+)`/g)].map((match) => match[1]);
  assert.equal(ownAndOtherCommands.length, 1, "the other entry that left is named once");
  assert.doesNotMatch(ownAndOtherReport.warning, /still on the stack/, "the move's own entry is not claimed to remain");
  assert.equal(spawnSync("sh", ["-c", ownAndOtherCommands[0]], { cwd: ownAndOther.main }).status, 0, ownAndOtherCommands[0]);
  assert.deepEqual(stashes(ownAndOther.main), ["On main: an older entry"], "the printed command restores it with its label");
  // Two entries left the stack (another session popped one meanwhile): neither is guessed at; each
  // gets a restore command that can be pasted.
  const twoGone = scene();
  fs.writeFileSync(path.join(twoGone.main, "a.txt"), "moved\n");
  const twoGoneReport = await moveEdits(twoGone.main, {
    to: twoGone.linked, paths: ["a.txt"],
    beforeDrop: async () => {
      await latePush(twoGone.main)();
      fs.writeFileSync(path.join(twoGone.main, "keep.txt"), "second late entry\n");
      git(twoGone.main, "stash", "push", "-q", "-m", "second late entry", "--", "keep.txt");
    },
    stackGit: async (cwd, args) => {
      await realStack(cwd, args);
      if (args[1] === "drop") await realStack(cwd, ["stash", "drop", "stash@{0}"]);
      return "";
    },
  });
  const warning = formatMoveEdits(twoGoneReport);
  assert.match(warning, /Git did not say which stash entry it dropped, and stash entry [0-9a-f]{40} .* is still on the stack\..* These entries left the stack meanwhile/);
  const commands = [...warning.matchAll(/`(git stash store -m [^`]+)`/g)].map((match) => match[1]);
  assert.equal(commands.length, 2, "one restore command per entry that left");
  for (const command of commands) assert.equal(spawnSync("sh", ["-c", command], { cwd: twoGone.main }).status, 0, command);
  assert.ok(["On main: it's $HOME", "On main: second late entry"].every((label) => stashes(twoGone.main).includes(label)), "the printed commands bring both back with their labels");
  console.log("✓ A failed store-back and an unreadable drop each recover, or say exactly how to recover, the other entry.");

  for (const [label, setUp, options, pattern] of [
    ["a path with no changes", () => {}, (s) => ({ to: s.linked, paths: ["keep.txt"] }), /keep\.txt has no uncommitted changes here/],
    ["a target that is no worktree", () => {}, (s) => ({ to: root, paths: ["a.txt"] }), /is not a linked worktree of this repo/],
    ["the main checkout as target", () => {}, (s) => ({ to: s.main, paths: ["a.txt"], from: s.linked }), /is not a linked worktree of this repo/],
    ["a target with its own edit to the path", (s) => fs.writeFileSync(path.join(s.linked, "a.txt"), "theirs\n"), (s) => ({ to: s.linked, paths: ["a.txt"] }),
      /already has uncommitted changes to a\.txt/],
    ["a path outside the checkout", () => {}, (s) => ({ to: s.linked, paths: ["../elsewhere.txt"] }), /is not inside this checkout/],
    ["no paths", () => {}, (s) => ({ to: s.linked, paths: [] }), /Expected at least one path after --/],
  ]) {
    const refused = scene();
    fs.writeFileSync(path.join(refused.main, "a.txt"), "mine\n");
    if (label === "the main checkout as target") fs.writeFileSync(path.join(refused.linked, "a.txt"), "mine\n");
    setUp(refused);
    const { from, ...input } = options(refused);
    await assert.rejects(moveEdits(from ?? refused.main, input), pattern, label);
    assert.deepEqual(stashes(refused.main), [], `${label}: nothing is stashed`);
    assert.equal(read(path.join(from ?? refused.main, "a.txt")), "mine\n", `${label}: the edit stays where it was`);
  }
  console.log("✓ A path with no changes, a target that is not a linked worktree, and a target with its own edits to a named path are refused before anything moves.");

  const conflict = scene();
  fs.writeFileSync(path.join(conflict.linked, "a.txt"), "feature line\n");
  git(conflict.linked, "commit", "-q", "-am", "Feature edit");
  fs.writeFileSync(path.join(conflict.main, "a.txt"), "main line\n");
  const failed = await moveEdits(conflict.main, { to: conflict.linked, paths: ["a.txt"] });
  assert.deepEqual([failed.ok, failed.status], [false, "apply-failed"]);
  assert.match(failed.reason, /did not apply cleanly .*stay in stash entry [0-9a-f]{40} \("roborepo-move-edits-/);
  assert.match(failed.reason, /a\.txt hold conflict markers there; resolve them in that worktree/);
  assert.match(read(path.join(conflict.linked, "a.txt")), /^<<<<<<< [\s\S]*main line[\s\S]*>>>>>>> /, "the target holds the conflict for the agent to resolve");
  assert.match(git(conflict.linked, "status", "--porcelain"), /^UU a\.txt$/m, "the conflicting path shows as unmerged in the target");
  assert.equal(stashes(conflict.main).length, 1, "a failed apply keeps the stash entry");
  assert.equal(git(conflict.main, "rev-parse", "stash@{0}"), failed.stash.oid, "the kept entry is the one reported");
  assert.equal(git(conflict.main, "show", `${failed.stash.oid}:a.txt`), "main line", "the kept entry holds the edit");
  console.log("✓ A failed apply keeps the stash entry and names it.");

  // Git refuses to restore an untracked file over one the target has committed: nothing conflicts,
  // and the target stays as it was, so the message must not claim the edits are there.
  const refusedApply = scene();
  fs.writeFileSync(path.join(refusedApply.linked, "new.txt"), "committed there\n");
  git(refusedApply.linked, "add", "new.txt");
  git(refusedApply.linked, "commit", "-q", "-m", "Add new.txt");
  fs.writeFileSync(path.join(refusedApply.main, "new.txt"), "untracked here\n");
  const notApplied = await moveEdits(refusedApply.main, { to: refusedApply.linked, paths: ["new.txt"] });
  assert.deepEqual([notApplied.ok, notApplied.status], [false, "apply-failed"]);
  assert.match(notApplied.reason, /did not apply .*or applied only in part\. The original edits stay in stash entry [0-9a-f]{40}/);
  assert.doesNotMatch(notApplied.reason, /conflict markers/, "no conflict is claimed when none exists");
  assert.equal(read(path.join(refusedApply.linked, "new.txt")), "committed there\n", "the target is unchanged");
  assert.equal(stashes(refusedApply.main).length, 1, "the entry is kept for recovery");
  console.log("✓ An apply Git refuses outright keeps the entry and says the edits may be missing, without claiming conflicts.");

  // One path conflicts while Git refuses to restore another: the message must still warn that edits
  // may be missing before it suggests dropping the entry.
  const mixed = scene();
  fs.writeFileSync(path.join(mixed.linked, "a.txt"), "feature line\n");
  fs.writeFileSync(path.join(mixed.linked, "new.txt"), "committed there\n");
  git(mixed.linked, "add", "a.txt", "new.txt");
  git(mixed.linked, "commit", "-q", "-m", "Feature edits");
  fs.writeFileSync(path.join(mixed.main, "a.txt"), "main line\n");
  fs.writeFileSync(path.join(mixed.main, "new.txt"), "untracked here\n");
  const mixedResult = await moveEdits(mixed.main, { to: mixed.linked, paths: ["a.txt", "new.txt"] });
  assert.deepEqual([mixedResult.ok, mixedResult.status], [false, "apply-failed"]);
  assert.match(mixedResult.reason, /Other edits may not have applied at all\..*git stash show --include-untracked [0-9a-f]{40}.*recover anything missing, then drop/,
    "a conflict message still warns about edits that never applied before the drop");
  assert.equal(git(mixed.main, "show", `${mixedResult.stash.oid}^3:new.txt`), "untracked here", "the kept entry still holds the refused file");
  console.log("✓ An apply that both conflicts and skips a file warns about missing edits before the drop.");

  // `git stash push -- <paths>` records every staged change, so a staged file outside the named paths
  // would move too.
  const staged = scene();
  fs.writeFileSync(path.join(staged.main, "a.txt"), "mine\n");
  fs.writeFileSync(path.join(staged.main, "keep.txt"), "staged by someone else\n");
  git(staged.main, "add", "keep.txt");
  await assert.rejects(moveEdits(staged.main, { to: staged.linked, paths: ["a.txt"] }), /staged changes outside the named paths \(keep\.txt\)/);
  assert.deepEqual(stashes(staged.main), [], "nothing is stashed");
  assert.equal(read(path.join(staged.linked, "keep.txt")), "keep\n", "the staged file does not reach the target");
  console.log("✓ Staged changes outside the named paths are refused before anything moves.");

  // A sandbox that would stop the move is found before the stash, so the edits stay where they are.
  const blocked = scene();
  fs.writeFileSync(path.join(blocked.main, "a.txt"), "stays\n");
  let asked = null;
  const blockedReport = await moveEdits(blocked.main, {
    to: blocked.linked, paths: ["a.txt"],
    blockedWrites: async (folders) => { asked = folders; return true; },
  });
  assert.deepEqual([blockedReport.ok, blockedReport.status], [false, "sandbox-blocked"], "a blocked move reports it");
  assert.equal(asked?.[0], fs.realpathSync(blocked.linked), "the target worktree is checked");
  assert.match(asked?.[1] ?? "", /[\\/]worktrees[\\/]/, "the target's own Git folder is checked");
  assert.equal(read(path.join(blocked.main, "a.txt")), "stays\n", "the edits stay in this checkout");
  assert.deepEqual(stashes(blocked.main), [], "no stash entry is made");
  console.log("✓ A move a sandbox would stop changes nothing.");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
