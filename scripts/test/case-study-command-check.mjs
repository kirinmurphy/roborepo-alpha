#!/usr/bin/env node
// `roborepo case-study config|where|save`: which folder a repo's case studies go to, and that `save`,
// which agents run unprompted outside Claude's sandbox, creates one new file there and nothing else.
//
// `save` locates everything from the account's own home, which no environment variable can move, so
// its behavior is checked through runCaseStudy with a temporary home; the real CLI is used for what
// the environment must not change.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { CONFIGURE_COMMAND, runCaseStudy } from "../cli/case-study.mjs";
import { shellQuote } from "../harnesses/shell-quote.mjs";
import { caseStudyScratchName, ledgerPathFor, settingsPathFor } from "../../modules/case-study/index.mjs";
import { caseStudyFilename } from "../../modules/case-study/filename.mjs";
import { createPlanFixture } from "./lib/plan-git-fixture.mjs";

const fx = createPlanFixture("roborepo-case-study-");

// `where` and `save` print the config command from their own copy; the package's setup prints the
// manifest's. Both must name the same command.
{
  const manifest = JSON.parse(fs.readFileSync(new URL("../../globals/packages/case-study-pack/package.config.json", import.meta.url), "utf8"));
  assert.equal(manifest.setup.command, CONFIGURE_COMMAND, "the case-study setup command matches the CLI's");
}

const { tmp } = fx;
const home = path.join(tmp, "home");
const stateRoot = path.join(home, ".roborepo");
const scratch = path.join(stateRoot, "scratch");
const posts = path.join(home, "notes", "posts");
const PLAN = "r39y8kgu";
const ARTICLE = "---\ntitle: One Writer for Every File\n---\n\nBody.\n";

try {
  const repo = fx.repository("demo-repo");
  const run = (...args) => runCaseStudy(args, { stateRoot, home, cwd: repo });
  const draft = (name, text = ARTICLE) => {
    const file = path.join(scratch, "case-study-test", name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return file;
  };
  const ledger = () => (fs.existsSync(ledgerPathFor(stateRoot)) ? JSON.parse(fs.readFileSync(ledgerPathFor(stateRoot), "utf8")).saved : []);
  const files = (folder) => (fs.existsSync(folder) ? fs.readdirSync(folder, { recursive: true }).sort() : []);
  // A refusal leaves the destination and the ledger exactly as they were.
  const refuses = (args, pattern, label) => {
    const before = [files(path.join(home, "notes")), ledger()];
    const report = run(...args);
    assert.equal(report.ok, false, `${label}: refused`);
    assert.match(report.reason, pattern, label);
    assert.deepEqual([files(path.join(home, "notes")), ledger()], before, `${label}: nothing written`);
    return report;
  };
  fs.mkdirSync(scratch, { recursive: true });

  // ---- nothing configured
  const unset = fx.roborepo(["case-study", "where"], { cwd: repo });
  assert.equal(unset.status, 1, "where exits non-zero with no folder set");
  assert.match(unset.stderr, /roborepo case-study config --destination/, "and prints the command that sets it");
  assert.match(unset.stderr, /\/case-study row of the portal's Agents page/, "and the portal row that sets it");
  const unsetSave = refuses(["save", PLAN, draft("a.md")], /No case study folder is set/, "save with no folder set");
  assert.match(unsetSave.command, /case-study config --destination/);

  // ---- config, through the real CLI
  const configure = (...args) => fx.roborepo(["case-study", "config", ...args], { cwd: repo });
  for (const args of [[], ["--destination"], ["--anonymize", "false"], ["--repo", "git:example.com/a/b"], ["--destination", "/x", "extra"]]) {
    const result = configure(...args);
    assert.equal(result.status, 1, `config ${args.join(" ")} is refused`);
    assert.match(result.stderr, /^Usage:/);
  }
  assert.match(configure("--destination", "notes/{repo}").stderr, /absolute path or start with ~\//);
  assert.match(configure("--repo", "demo-repo", "--destination", "/x").stderr, /repo id/);
  assert.match(configure("--repo", "git:example.com/a/b", "--anonymize", "no").stderr, /true or false/);
  assert.ok(!fs.existsSync(settingsPathFor(stateRoot)), "a refused config writes nothing");
  assert.equal(configure("--destination", "~/notes/posts/{repo}").status, 0);

  // ---- where
  assert.match(run("where").reason, /notes\/posts does not exist/, "a missing parent is reported before anything is written");
  fs.mkdirSync(posts, { recursive: true });
  const found = run("where");
  assert.equal(found.ok, true, found.reason);
  assert.equal(found.repository.name, "demo-repo");
  assert.equal(found.destination, path.join(posts, "demo-repo"), "~ is the account's home and {repo} the repo name");
  assert.equal(found.anonymize, true, "anonymize defaults to true");
  assert.equal(found.saved, null);
  assert.ok(!fs.existsSync(found.destination), "where creates nothing");
  const { repositoryId } = found.repository;
  const validated = fx.json(fx.roborepo(["plans", "validate", "--json"], { cwd: repo }), "validate");
  assert.deepEqual(found.repository, validated.repository, "the repo is the one plans validate reports");

  // The draft's scratch folder is the repo's own, and fits the scratch name rule for any plan id.
  assert.equal(found.scratch, null, "no scratch name without a plan");
  const scratchName = run("where", PLAN).scratch;
  assert.match(scratchName, new RegExp(`^case-study-${PLAN}-[0-9a-f]{12}$`));
  assert.equal(run("where", PLAN).scratch, scratchName, "the same name on every run");
  assert.notEqual(caseStudyScratchName({ repositoryId: "git:example.com/other/repo", planId: PLAN }), scratchName, "another repo's plan with the same id gets its own folder");
  const longName = caseStudyScratchName({ repositoryId, planId: "a".repeat(200) });
  assert.match(longName, /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/, "a long legacy id still makes a valid scratch name");
  assert.equal(fx.roborepo(["scratch", longName], { cwd: repo }).status, 0, "roborepo scratch accepts it");

  assert.equal(configure("--repo", repositoryId, "--anonymize", "false").status, 0);
  assert.deepEqual([run("where").destination, run("where").anonymize], [path.join(posts, "demo-repo"), false], "an override without a folder keeps the default one");
  assert.equal(configure("--repo", repositoryId, "--destination", path.join(posts, "demo_override")).status, 0);
  assert.deepEqual([run("where").destination, run("where").anonymize], [path.join(posts, "demo_override"), false], "an override wins, and setting one field keeps the other");
  const folder = path.join(posts, "demo_override");

  // ---- save
  const first = draft("first.md");
  const saved = run("save", PLAN, first);
  assert.equal(saved.ok, true, saved.reason);
  assert.equal(saved.path, path.join(folder, "one-writer-for-every-file.md"));
  assert.equal(fs.readFileSync(saved.path, "utf8"), ARTICLE);
  assert.deepEqual(files(posts), ["demo_override", path.join("demo_override", "one-writer-for-every-file.md")], "one new file in a new folder");
  assert.deepEqual(ledger().map(({ savedAt, ...entry }) => entry), [{ planId: PLAN, repositoryId, path: saved.path }]);
  assert.equal(run("where", PLAN).saved.path, saved.path, "where reports the saved path");
  assert.equal(run("where", "other001").saved, null);

  // ---- save refusals
  refuses(["save", PLAN, draft("again.md", "# Another Title Entirely\n")], /already has a case study/, "a second save of one plan");
  refuses(["save", "other001", first], /already exists/, "an existing filename");
  assert.equal(fs.readFileSync(saved.path, "utf8"), ARTICLE, "the existing article is untouched");
  const victim = path.join(tmp, "victim.md");
  fs.symlinkSync(victim, path.join(folder, "a-linked-name.md"));
  refuses(["save", "other001", draft("linked.md", "# A Linked Name\n")], /already exists/, "a link at the target filename");
  assert.ok(!fs.existsSync(victim), "the link is not followed");

  const outside = path.join(tmp, "outside.md");
  fs.writeFileSync(outside, "# Outside The Store\n");
  refuses(["save", "other001", outside], /must be inside the scratch folder/, "a draft outside scratch, in the system temp folder");
  const linkOut = path.join(scratch, "link-out.md");
  fs.symlinkSync(outside, linkOut);
  refuses(["save", "other001", linkOut], /must be inside the scratch folder/, "a draft that links out of scratch");
  const text = draft("notes.txt", "# Not A Markdown File\n");
  refuses(["save", "other001", text], /must be a \.md file/, "a draft that is not Markdown");
  const disguised = path.join(scratch, "disguised.md");
  fs.symlinkSync(text, disguised);
  refuses(["save", "other001", disguised], /must be a \.md file/, "an .md link to another kind of file");
  refuses(["save", "other001", path.join(scratch, "absent.md")], /was not found/, "a missing draft");
  for (const id of ["Bad Id", "../x", "", "a_b"]) refuses(["save", id, first], /Not a plan id/, `plan id ${JSON.stringify(id)}`);
  refuses(["save", "other001"], /^Usage:/, "a missing draft argument");
  refuses(["save", "other001", first, "/tmp/elsewhere"], /^Usage:/, "a target path");
  for (const title of ["# Claude\n", "# AGENTS\n", "No title.\n", "```sh\n# Only A Comment\n```\n"]) {
    refuses(["save", "other001", draft("title.md", title)], /title of at least two words/, `title from ${JSON.stringify(title)}`);
  }

  // ---- an unusable destination
  const setFolder = (destination) => assert.equal(runCaseStudy(["config", "--repo", repositoryId, "--destination", destination], { stateRoot, home, cwd: repo }).ok, true);
  const second = draft("second.md", "# The Second Article\n");
  setFolder(path.join(home, "missing", "posts"));
  refuses(["save", "other001", second], /does not exist/, "a destination whose parent does not exist");
  assert.ok(!fs.existsSync(path.join(home, "missing")), "no tree is created");
  setFolder(saved.path);
  refuses(["save", "other001", second], /is not a folder/, "a destination that is a file");

  // ---- a destination swapped for a link, as an agent could do to a folder in its own checkout
  const guarded = path.join(home, ".claude", "agents");
  fs.mkdirSync(guarded, { recursive: true });
  const swapped = path.join(home, "notes", "swapped");
  fs.symlinkSync(guarded, swapped);
  for (const [destination, label] of [[swapped, "a linked folder"], [path.join(swapped, "new"), "a new folder under a linked parent"]]) {
    setFolder(destination);
    refuses(["save", "other001", second], /a link that leads to .*agents/, label);
    assert.match(run("where").reason, /a link that leads to/, `where reports ${label} before an article is written`);
  }
  fs.mkdirSync(path.join(guarded, "deep"));
  setFolder(path.join(swapped, "deep"));
  refuses(["save", "other001", second], /a link that leads to/, "an existing folder under a linked parent");
  assert.deepEqual(files(guarded), ["deep"], "nothing is written through a link");
  // Swapped after the first check, just before the save enters the folder: refused.
  const racing = path.join(home, "notes", "racing");
  fs.mkdirSync(racing);
  setFolder(racing);
  const ledgerBefore = ledger();
  const chdir = process.chdir;
  process.chdir = (folder) => {
    if (folder === racing && !fs.lstatSync(racing).isSymbolicLink()) {
      fs.rmdirSync(racing);
      fs.symlinkSync(guarded, racing);
    }
    return chdir(folder);
  };
  try {
    assert.match(run("save", "other001", second).reason, /a link that leads to/, "a folder swapped for a link during the save");
  } finally {
    process.chdir = chdir;
  }
  assert.ok(fs.lstatSync(racing).isSymbolicLink(), "the swap happened");
  assert.deepEqual([files(guarded), ledger()], [["deep"], ledgerBefore], "the article is not left behind the link");
  // Swapped once the save stands in the checked folder, just before the file is created: the file
  // still lands in that folder, wherever its path now leads.
  const racingAgain = path.join(home, "notes", "racing-again");
  const movedAside = path.join(home, "notes", "racing-moved");
  fs.mkdirSync(racingAgain);
  setFolder(racingAgain);
  const filename = caseStudyFilename(fs.readFileSync(second, "utf8"));
  const openSync = fs.openSync;
  fs.openSync = (file, ...rest) => {
    if (file === filename && !fs.existsSync(movedAside)) {
      fs.renameSync(racingAgain, movedAside);
      fs.symlinkSync(guarded, racingAgain);
    }
    return openSync(file, ...rest);
  };
  try {
    assert.equal(run("save", "other001", second).ok, true, "the save completes in the folder it checked");
  } finally {
    fs.openSync = openSync;
  }
  assert.ok(fs.lstatSync(racingAgain).isSymbolicLink(), "the second swap happened");
  assert.deepEqual([files(guarded), files(movedAside)], [["deep"], [filename]], "the article is in the checked folder, never behind the link");
  fs.unlinkSync(racingAgain);
  fs.rmSync(movedAside, { recursive: true });
  fs.writeFileSync(ledgerPathFor(stateRoot), `${JSON.stringify({ schemaVersion: 1, saved: ledgerBefore }, null, 2)}\n`);
  fs.symlinkSync(path.join(home, "absent"), path.join(home, "notes", "dangling"));
  setFolder(path.join(home, "notes", "dangling"));
  refuses(["save", "other001", second], /is not a folder/, "a link that leads nowhere");
  // The account's home may itself be reached through a link.
  const linkedHome = path.join(tmp, "linked-home");
  fs.symlinkSync(home, linkedHome);
  setFolder("~/notes/posts/via-home");
  assert.equal(runCaseStudy(["where"], { stateRoot, home: linkedHome, cwd: repo }).ok, true, "a linked home is accepted");

  // ---- a folder set in other letter case, where the disk ignores case, is the same folder
  const cased = path.join(home, "notes", "cased");
  fs.mkdirSync(cased);
  if (fs.existsSync(path.join(home, "notes", "CASED"))) {
    setFolder(path.join(home, "notes", "CASED"));
    const casedDraft = draft("cased.md", "# Cased Folder\n");
    const report = run("save", "case001", casedDraft);
    assert.equal(report.ok, true, report.reason);
    assert.deepEqual(fs.readdirSync(cased), ["cased-folder.md"]);
  }

  // ---- saves in separate processes at once: one article per plan, and every entry kept
  const concurrent = path.join(home, "notes", "concurrent");
  setFolder(concurrent);
  const saveModule = new URL("../cli/case-study.mjs", import.meta.url).href;
  const saveInChild = (planId, file) => new Promise((resolve, reject) => {
    const script = `import { runCaseStudy } from ${JSON.stringify(saveModule)};
      process.stdout.write(JSON.stringify(runCaseStudy(["save", ${JSON.stringify(planId)}, ${JSON.stringify(file)}], { stateRoot: ${JSON.stringify(stateRoot)}, home: ${JSON.stringify(home)}, cwd: ${JSON.stringify(repo)} })));`;
    execFile(process.execPath, ["--input-type=module", "-e", script], (error, stdout) => (error ? reject(error) : resolve(JSON.parse(stdout))));
  });
  const drafts = ["Race One", "Race Two", "Race Three", "Race Four"].map((title, i) => draft(`race-${i}.md`, `# ${title}\n`));
  const results = await Promise.all([saveInChild("race001", drafts[0]), saveInChild("race001", drafts[1]), saveInChild("race002", drafts[2]), saveInChild("race003", drafts[3])]);
  assert.equal(results.slice(0, 2).filter((report) => report.ok).length, 1, "two saves of one plan: exactly one succeeds");
  assert.match(results.slice(0, 2).find((report) => !report.ok).reason, /already has a case study/);
  assert.ok(results.slice(2).every((report) => report.ok), "saves of other plans succeed");
  assert.deepEqual(ledger().map((entry) => entry.planId).filter((id) => id.startsWith("race")).sort(), ["race001", "race002", "race003"], "no entry is lost");
  assert.equal(files(concurrent).length, 3, "one article per plan");
  assert.ok(!fs.existsSync(path.join(stateRoot, "case-study", "save.lock")), "the lock is released");

  // ---- a failed ledger write leaves no article, and no folder it made
  const fresh = path.join(posts, "fresh");
  setFolder(fresh);
  const kept = fs.readFileSync(ledgerPathFor(stateRoot), "utf8");
  fs.writeFileSync(ledgerPathFor(stateRoot), "{");
  assert.match(run("save", "other001", second).reason, /not valid JSON/, "an unreadable ledger is refused, not replaced");
  assert.equal(fs.readFileSync(ledgerPathFor(stateRoot), "utf8"), "{");
  fs.writeFileSync(ledgerPathFor(stateRoot), '{"schemaVersion":1,"saved":{}}');
  assert.match(run("save", "other001", second).reason, /written\.json does not hold a list/, "a ledger of the wrong shape is refused by name");
  fs.writeFileSync(ledgerPathFor(stateRoot), kept);
  // The lock and the article succeed, then the ledger's temporary file cannot be written: the save
  // takes back the article and the folder it made. `run` saves in this process, so its pid names
  // the temporary file.
  const blockedTemp = `${ledgerPathFor(stateRoot)}.${process.pid}.tmp`;
  fs.mkdirSync(path.join(blockedTemp, "occupied"), { recursive: true });
  try {
    const report = run("save", "other001", second);
    assert.equal(report.ok, false, "a failed ledger write fails the save");
    assert.match(report.reason, /EISDIR|directory/i, "it fails at the ledger write, after the article was created");
  } finally {
    fs.rmSync(blockedTemp, { recursive: true });
  }
  assert.ok(!fs.existsSync(fresh), "the article and the folder it created are removed");
  assert.equal(fs.readFileSync(ledgerPathFor(stateRoot), "utf8"), kept, "the ledger is unchanged");
  // Root ignores folder modes, so these two run only as an ordinary user.
  if (process.getuid?.() !== 0 && process.platform !== "win32") {
    const stateFolder = path.dirname(ledgerPathFor(stateRoot));
    const withMode = (target, mode, check) => {
      const original = fs.statSync(target).mode;
      fs.chmodSync(target, mode);
      try {
        check();
      } finally {
        fs.chmodSync(target, original);
      }
    };
    const terminalCommand = `cd ${shellQuote(repo)} && roborepo case-study save other001 ${shellQuote(second)}`;
    withMode(stateFolder, 0o500, () => {
      const report = refuses(["save", "other001", second], /may not write the case study/, "an unwritable ledger");
      assert.equal(report.command, terminalCommand);
    });
    assert.ok(!fs.existsSync(fresh), "the folder it created is removed too");
    withMode(posts, 0o500, () => {
      const report = runCaseStudy(["save", "other001", path.relative(repo, second)], { stateRoot, home, cwd: repo });
      assert.equal(report.status, "write-refused");
      assert.equal(report.command, terminalCommand, "the terminal command has absolute paths and the repo folder");
    });
    // A linked worktree is gone once its plan is closed, so the command names the primary checkout.
    const linked = fx.worktree(repo, "feature/linked");
    withMode(posts, 0o500, () => {
      assert.equal(runCaseStudy(["save", "other001", second], { stateRoot, home, cwd: linked.path }).command, terminalCommand);
    });
  }
  assert.equal(run("save", "other001", second).ok, true, "the retry starts clean");

  // ---- the environment cannot move the state root or the home
  // The fixture's HOME and state root are not this account's own, as an agent's override would be.
  for (const [label, env] of [["ROBOREPO_STATE_ROOT", {}], ["HOME", { ROBOREPO_STATE_ROOT: "" }]]) {
    const before = files(posts);
    const moved = fx.roborepo(["case-study", "save", "third001", draft("third.md", "# The Third Article\n"), "--json"], { cwd: repo, env });
    assert.equal(moved.status, 1, `${label} override is refused`);
    assert.match(fx.json(moved, label).reason, /only with your account's own ~\/\.roborepo/);
    assert.deepEqual(files(posts), before);
  }

  // ---- a repo folder with a hidden name cannot fill {repo}
  const hidden = fx.repository(".claude-like");
  const hiddenWhere = runCaseStudy(["where"], { stateRoot, home, cwd: hidden });
  assert.equal(hiddenWhere.ok, false);
  assert.match(hiddenWhere.reason, /cannot fill \{repo\}/);

  // ---- filenames
  for (const [markdown, expected] of [
    ["# One Save Button, Two Sources\n", "one-save-button-two-sources.md"],
    ["---\ntitle: \"Read/Write Splitting — a User's Guide\"\n---\n# Ignored Heading\n", "read-write-splitting-a-users-guide.md"],
    ["# Faceted Search in Postgres: One Aggregation Instead of a Dedicated Engine\n", "faceted-search-in-postgres.md"],
    ["# Promoting Data Through an Immutable Release Artifact Today\n", "promoting-data-through-an-immutable-release.md"],
    ["---\r\ntitle: Windows Line Endings\r\n---\r\n", "windows-line-endings.md"],
    ["# Café Orders at Scale\n", "cafe-orders-at-scale.md"],
    ["# 中文标题\n", "中文标题.md"],
  ]) assert.equal(caseStudyFilename(markdown), expected);
  assert.ok(caseStudyFilename(`# ${"word ".repeat(40)}`).length <= 53, "a long title is cut to 50 characters plus .md");
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log("ok: case-study command");
