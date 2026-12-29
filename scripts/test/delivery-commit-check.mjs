#!/usr/bin/env node
// `roborepo delivery commit` through the real CLI: it commits exactly the named paths on a feature
// branch, leaves other staged changes staged, and refuses every state its table names.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isBodyLocation } from "../cli/guarded-file.mjs";
import { createPlanFixture } from "./lib/plan-git-fixture.mjs";

const fx = createPlanFixture("roborepo-delivery-commit-");
const { git, tryGit, roborepo, json, repository, tmp } = fx;
let messages = 0;
const messageFile = (text = "Add the thing") => {
  const file = path.join(tmp, "messages", `m${(messages += 1)}.txt`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${text}\n`);
  return file;
};
const commit = (cwd, paths, { message = messageFile(), env } = {}) => roborepo(["delivery", "commit", "--message-file", message, "--json", "--", ...paths], { cwd, env });
const committed = (result, label) => {
  assert.equal(result.status, 0, `${label}\n${result.stdout}${result.stderr}`);
  const report = json(result, label);
  assert.equal(report.status, "committed", label);
  return report;
};
const refused = (result, pattern, label) => {
  assert.equal(result.status, 1, `${label} refuses\n${result.stdout}${result.stderr}`);
  assert.match(json(result, label).reason, pattern, label);
};
const write = (root, file, text) => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), text);
};

try {
  const root = repository("app", { "src/keep.txt": "keep\n", "src/gone.txt": "gone\n", "src/edit.txt": "v1\n" }, { store: false });
  git(root, "switch", "--quiet", "-c", "feat-commit");

  // ---- only the named paths, a deleted file and a new one included; other staged paths stay staged
  write(root, "src/edit.txt", "v2\n");
  fs.rmSync(path.join(root, "src/gone.txt"));
  write(root, "src/new.txt", "new\n");
  write(root, "src/keep.txt", "staged elsewhere\n");
  git(root, "add", "--", "src/keep.txt");
  const report = committed(commit(root, ["src/edit.txt", "src/gone.txt", "src/new.txt"]), "a feature-branch commit");
  assert.deepEqual(report.paths, ["src/edit.txt", "src/gone.txt", "src/new.txt"]);
  const changed = git(root, "show", "--name-status", "--format=", "HEAD").split("\n").sort();
  assert.deepEqual(changed, ["A\tsrc/new.txt", "D\tsrc/gone.txt", "M\tsrc/edit.txt"], "the commit holds exactly the named paths");
  assert.equal(git(root, "log", "-1", "--format=%s"), "Add the thing", "the message comes from the file");
  assert.equal(git(root, "diff", "--cached", "--name-only"), "src/keep.txt", "the other staged path stays staged and out of the commit");
  git(root, "reset", "--quiet", "--", "src/keep.txt");
  git(root, "checkout", "--quiet", "--", "src/keep.txt");

  // ---- the repo's own commit hooks never run; the report names them
  const marker = path.join(tmp, "hook-ran");
  fs.writeFileSync(path.join(root, ".git", "hooks", "pre-commit"), `#!/bin/sh\ntouch ${JSON.stringify(marker)}\n`, { mode: 0o755 });
  write(root, "src/edit.txt", "v3\n");
  const hooked = committed(commit(root, ["src/edit.txt"]), "a commit in a repo with hooks");
  assert.deepEqual(hooked.skippedHooks, ["pre-commit"]);
  assert.equal(fs.existsSync(marker), false, "the repo's hook did not run");
  const text = roborepo(["delivery", "commit", "--message-file", messageFile(), "--", "src/edit.txt"], { cwd: (write(root, "src/edit.txt", "v4\n"), root) });
  assert.match(text.stdout, /git hook run pre-commit/, "the text report prints how to run the skipped hook");
  fs.rmSync(path.join(root, ".git", "hooks", "pre-commit"));

  // ---- paths
  write(root, "src/edit.txt", "v5\n");
  refused(commit(root, ["../outside.txt"]), /outside this checkout/, "a path outside the checkout");
  refused(commit(root, [".git/config"]), /inside the Git folder/, "a path in the Git folder");
  write(root, "certs/key.pem", "secret\n");
  refused(commit(root, ["certs/key.pem"]), /credential denylist/, "a credential file");
  refused(commit(root, ["src/missing.txt"]), /neither tracked nor present/, "a path that does not exist");
  refused(commit(root, ["certs"]), /credential denylist \(certs\/key\.pem\)/, "a folder holding a credential file");
  // Pathspec magic is taken literally: `:` is not the whole tree, and a glob is not expanded.
  refused(commit(root, [":"]), /neither tracked nor present/, "a bare `:`");
  refused(commit(root, ["."]), /the whole checkout; name the paths/, "the checkout root");
  write(root, "..notes.txt", "dots\n");
  committed(commit(root, ["..notes.txt"]), "a top-level file whose name starts with two dots");
  refused(commit(root, ["cert*"]), /neither tracked nor present/, "a glob");
  refused(commit(root, [":(glob)**"]), /neither tracked nor present/, "a magic pathspec");
  assert.equal(git(root, "diff", "--cached", "--name-only"), "", "nothing was staged");
  assert.equal(git(root, "diff", "--cached", "--name-only"), "", "the refused folder left nothing staged");
  fs.rmSync(path.join(root, "certs"), { recursive: true });
  write(root, "docs/a.md", "a\n");
  write(root, "docs/deep/b.md", "b\n");
  committed(commit(root, ["docs"]), "a folder of ordinary files");
  assert.deepEqual(git(root, "show", "--name-only", "--format=", "HEAD").split("\n").sort(), ["docs/a.md", "docs/deep/b.md"]);
  // A folder that already has tracked files: its new files are committed too.
  write(root, "docs/a.md", "a2\n");
  write(root, "docs/new.md", "new\n");
  committed(commit(root, ["docs"]), "a tracked folder with a new file");
  assert.deepEqual(git(root, "show", "--name-only", "--format=", "HEAD").split("\n").sort(), ["docs/a.md", "docs/new.md"]);
  assert.equal(git(root, "status", "--porcelain", "--", "docs"), "", "nothing under the folder is left behind");
  fs.symlinkSync(tmp, path.join(root, "escape"));
  refused(commit(root, ["escape/hook-ran"]), /outside this checkout/, "a symlink out of the checkout");
  // A named symlink is committed as the link, never as the file it points to.
  write(root, "src/target.txt", "target, edited\n");
  fs.symlinkSync("target.txt", path.join(root, "src", "pointer"));
  committed(commit(root, ["src/pointer"]), "a symlink inside the checkout");
  assert.deepEqual(git(root, "show", "--name-only", "--format=", "HEAD").split("\n"), ["src/pointer"], "only the link is committed");
  assert.equal(git(root, "cat-file", "-p", "HEAD:src/pointer"), "target.txt", "the commit stores the link");
  fs.rmSync(path.join(root, "src", "target.txt"));
  // A dangling symlink is still a path Git can commit.
  fs.symlinkSync("nowhere.txt", path.join(root, "src", "dangling"));
  committed(commit(root, ["src/dangling"]), "a dangling symlink");
  assert.equal(git(root, "cat-file", "-p", "HEAD:src/dangling"), "nowhere.txt");
  // Git can stage some paths and still fail the add: none of them is left staged.
  fs.writeFileSync(path.join(root, ".gitignore"), "ignored.txt\n");
  git(root, "add", "--", ".gitignore");
  git(root, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "ignore", "--", ".gitignore");
  write(root, "src/fresh-add.txt", "fresh\n");
  write(root, "ignored.txt", "ignored\n");
  refused(commit(root, ["src/fresh-add.txt", "ignored.txt"]), /git add failed/, "an ignored path in the list");
  assert.equal(git(root, "diff", "--cached", "--name-only"), "", "a failed add leaves nothing staged");
  fs.rmSync(path.join(root, "src", "fresh-add.txt"));
  fs.rmSync(path.join(root, "ignored.txt"));

  // ---- a commit Git refuses leaves a new file untracked again
  write(root, "src/fresh.txt", "fresh\n");
  const noIdentity = commit(root, ["src/fresh.txt"], { env: { GIT_AUTHOR_NAME: "", GIT_AUTHOR_EMAIL: "", GIT_COMMITTER_NAME: "", GIT_COMMITTER_EMAIL: "", GIT_CONFIG_GLOBAL: "/dev/null", HOME: tmp, EMAIL: "" } });
  assert.notEqual(noIdentity.status, 0, "Git refuses a commit with no identity");
  {
    assert.match(json(noIdentity, "a commit with no identity").reason, /git commit failed/);
    assert.equal(git(root, "diff", "--cached", "--name-only"), "", "the new file is not left staged");
  }
  fs.rmSync(path.join(root, "src/fresh.txt"));

  // ---- a filter set in the repo's own config
  write(root, ".gitattributes", "*.big filter=bigfile\n");
  git(root, "config", "filter.bigfile.clean", "cat");
  write(root, "data/blob.big", "payload\n");
  refused(commit(root, ["data/blob.big"]), /Git filter set in this repo's own config, which RoboRepo turns off/, "a repo-only filter");
  // Also defined globally: the runner still turns the driver off, so the file is still refused.
  const globalConfig = path.join(tmp, "global-gitconfig");
  fs.writeFileSync(globalConfig, "[filter \"bigfile\"]\n\tclean = cat\n");
  refused(commit(root, ["data/blob.big"], { env: { GIT_CONFIG_GLOBAL: globalConfig } }), /Git filter set in this repo's own config, which RoboRepo turns off/, "a filter defined both globally and in the repo");
  git(root, "config", "--unset", "filter.bigfile.clean");

  // ---- branches
  const onBranch = (branch, label, pattern = /protected/) => {
    git(root, "switch", "--quiet", "-C", branch);
    write(root, "src/edit.txt", `${branch}\n`);
    refused(commit(root, ["src/edit.txt"]), pattern, label);
    git(root, "checkout", "--quiet", "--", "src/edit.txt");
  };
  onBranch("main", "main");
  onBranch("master", "master");
  onBranch("repo-plans", "the plans branch");
  git(root, "switch", "--quiet", "-C", "release");
  write(root, "src/edit.txt", "release\n");
  refused(commit(root, ["src/edit.txt"], { env: { ROBOREPO_PROTECTED_BRANCHES: "release" } }), /protected/, "a configured protected branch");
  git(root, "checkout", "--quiet", "--", "src/edit.txt");
  // The remote's default branch, asked of the remote when it is not recorded, then as recorded.
  const origin = path.join(tmp, "remotes", "app.git");
  git(origin, "symbolic-ref", "HEAD", "refs/heads/trunk");
  git(root, "push", "--quiet", "origin", "main:trunk");
  onBranch("trunk", "the remote's default branch, asked of the remote", /default branch of origin/);
  git(root, "remote", "set-head", "origin", "trunk");
  onBranch("trunk", "the remote's recorded default branch");
  git(root, "switch", "--quiet", "-C", "trunk");
  git(root, "config", "branch.trunk.remote", ".");
  write(root, "src/edit.txt", "trunk\n");
  refused(commit(root, ["src/edit.txt"]), /default branch of origin|protected/, "origin's default branch when the upstream remote is another");
  git(root, "checkout", "--quiet", "--", "src/edit.txt");
  git(root, "config", "--unset", "branch.trunk.remote");
  git(root, "remote", "set-head", "origin", "--delete");
  git(root, "switch", "--quiet", "feat-commit");
  const originUrl = git(root, "remote", "get-url", "origin");
  git(root, "remote", "set-url", "origin", path.join(tmp, "nowhere.git"));
  write(root, "src/edit.txt", "offline\n");
  refused(commit(root, ["src/edit.txt"]), /not recorded locally and the remote could not be asked/, "an unrecorded default the remote cannot answer");
  git(root, "remote", "set-url", "origin", originUrl);
  git(root, "checkout", "--quiet", "--", "src/edit.txt");

  git(root, "switch", "--quiet", "--detach");
  write(root, "src/edit.txt", "detached\n");
  refused(commit(root, ["src/edit.txt"]), /detached/, "a detached HEAD");
  git(root, "checkout", "--quiet", "--", "src/edit.txt");
  git(root, "switch", "--quiet", "feat-commit");

  // ---- a merge in progress
  git(root, "switch", "--quiet", "-c", "side");
  write(root, "src/edit.txt", "side\n");
  git(root, "commit", "--quiet", "-am", "side");
  git(root, "switch", "--quiet", "feat-commit");
  write(root, "src/edit.txt", "feature\n");
  git(root, "commit", "--quiet", "-am", "feature");
  assert.notEqual(tryGit(root, "merge", "--quiet", "side").status, 0, "the fixture merge conflicts");
  refused(commit(root, ["src/edit.txt"]), /merge is in progress/, "a merge in progress");
  git(root, "merge", "--abort");

  // ---- a repo with no remote uses the fixed names alone
  const lone = path.join(tmp, "lone");
  git(tmp, "init", "--quiet", "--initial-branch=main", lone);
  write(lone, "a.txt", "a\n");
  git(lone, "add", "--", "a.txt");
  git(lone, "commit", "--quiet", "-m", "init");
  git(lone, "switch", "--quiet", "-c", "feat");
  write(lone, "a.txt", "b\n");
  committed(commit(lone, ["a.txt"]), "a feature branch in a repo with no remote");

  // ---- usage and the message file's location
  refused(roborepo(["delivery", "commit", "--message-file", messageFile(), "--json"], { cwd: root }), /Usage/, "no paths");
  // A file verified to be outside the accepted folders stands for "elsewhere".
  const outside = [fileURLToPath(new URL("../../package.json", import.meta.url)), process.execPath, "/etc/hosts"]
    .find((file) => fs.existsSync(file) && !isBodyLocation(path.dirname(fs.realpathSync(file))));
  assert.ok(outside, "a file outside the accepted message folders exists");
  refused(roborepo(["delivery", "commit", "--message-file", outside, "--json", "--", "src/edit.txt"], { cwd: root }), /Commit message file/, "a message file outside the accepted folders");

  console.log("delivery-commit-check: ok");
} finally {
  fx.cleanup();
}
