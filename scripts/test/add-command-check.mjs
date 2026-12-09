#!/usr/bin/env node
// `roborepo add skill` in an isolated home: a folder becomes a workspace package that is turned on,
// leaves the original alone, and prints a receipt; --off and --id; refusals that write
// nothing (a taken id, a folder without SKILL.md, a catalog that does not validate, a name a harness
// already uses for its own skill, also refused by `package dev create`); `package remove`
// afterwards; and a GitHub-style URL (a file:// fixture repo) going through the source add and the
// install service's own confirmation.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { isolateGitConfig } from "./lib/git-config.mjs";
import { makeSourceRoots, runCli } from "./fixtures/package-sources.mjs";

const roots = (() => {
  const made = makeSourceRoots("roborepo-add-command-");
  const restore = isolateGitConfig(made.tmp);
  return { ...made, env: { ...made.env, GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL, GIT_CONFIG_NOSYSTEM: "1" }, restore };
})();

const skillMd = (name, description) => `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n\nBody.\n`;
const cli = (...args) => runCli(roots.env, args);
const registry = () => {
  try {
    return JSON.parse(fs.readFileSync(path.join(roots.stateRoot, "enabled-packages.json"), "utf8")).packages || [];
  } catch {
    return [];
  }
};
const claudeSkill = (id) => path.join(roots.home, ".claude", "skills", id);

function makeSkillFolder(name, { description = `${name} fixture skill.`, extra = {} } = {}) {
  const dir = path.join(roots.tmp, "mine", name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "SKILL.md"), skillMd(name, description));
  for (const [rel, content] of Object.entries(extra)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
  return dir;
}

function treeHash(dir) {
  const hash = crypto.createHash("sha256");
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true }).sort((a, b) => path.join(a.parentPath, a.name).localeCompare(path.join(b.parentPath, b.name)))) {
    const full = path.join(entry.parentPath, entry.name);
    hash.update(path.relative(dir, full));
    if (entry.isFile()) hash.update(fs.readFileSync(full));
  }
  return hash.digest("hex");
}

function addJson(...args) {
  const result = cli("add", "skill", ...args, "--json");
  return { ...result, receipt: result.stdout.trim() ? JSON.parse(result.stdout) : null };
}

function git(cwd, ...args) {
  const result = spawnSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

function makeRepo(name, files) {
  const dir = path.join(roots.tmp, "repos", name);
  fs.mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q");
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "fixture");
  return { url: pathToFileURL(dir).href, head: git(dir, "rev-parse", "HEAD") };
}

try {
  // A folder becomes a workspace package, turned on, with a receipt; the original is unchanged.
  {
    const folder = makeSkillFolder("my-reviewer", { extra: { "references/checklist.md": "- check\n" } });
    fs.mkdirSync(path.join(folder, ".git"));
    fs.writeFileSync(path.join(folder, ".git", "HEAD"), "ref: refs/heads/main\n");
    const before = treeHash(folder);
    const text = cli("add", "skill", folder);
    assert.equal(text.status, 0, text.output);
    assert.equal(treeHash(folder), before, "the original folder is unchanged");

    const packageDir = path.join(roots.workspaceDir, "my-reviewer");
    const config = JSON.parse(fs.readFileSync(path.join(packageDir, "package.config.json"), "utf8"));
    assert.deepEqual(config.resources, [{ type: "skill", id: "my-reviewer", source: "skills/my-reviewer", invocation: "auto", risk: "low" }]);
    assert.equal(config.description, "my-reviewer fixture skill.", "the description comes from SKILL.md");
    assert.ok(fs.existsSync(path.join(packageDir, "skills", "my-reviewer", "references", "checklist.md")), "the whole folder is copied");
    assert.ok(!fs.existsSync(path.join(packageDir, "skills", "my-reviewer", ".git")), ".git is not copied into the workspace");
    assert.ok(registry().includes("my-reviewer"), "the package is turned on");
    assert.ok(fs.lstatSync(claudeSkill("my-reviewer")).isSymbolicLink(), "Claude now shows the skill");

    assert.match(text.stdout, /^Added skill: my-reviewer$/m);
    assert.match(text.stdout, /^Package: +my-reviewer \(Local, on\)$/m);
    assert.match(text.stdout, /^Wrote: +.*my-reviewer\/package\.config\.json$/m);
    assert.match(text.stdout, /skills\/my-reviewer\/$/m);
    assert.match(text.stdout, /^Copied from: .*\(your copy is unchanged\)$/m);
    assert.match(text.stdout, /^Applied: +.*Claude Code skills/m);
    assert.match(text.stdout, /^Inspect: +roborepo package inspect my-reviewer$/m);
    assert.match(text.stdout, /^Turn off: +roborepo package disable my-reviewer$/m);
    assert.match(text.stdout, /^Remove: +roborepo package remove my-reviewer +\(leaves the folder in your workspace\)$/m);

    // An existing id is refused and nothing is written.
    const again = addJson(folder);
    assert.equal(again.status, 6, again.output);
    assert.match(again.stderr, /a package named my-reviewer already exists/);
    assert.deepEqual(fs.readdirSync(roots.workspaceDir).filter((name) => name.startsWith("my-reviewer")), ["my-reviewer"]);

    // `package remove` turns it off and leaves the workspace folder.
    const removed = cli("package", "remove", "my-reviewer");
    assert.equal(removed.status, 0, removed.output);
    assert.ok(!registry().includes("my-reviewer"), "remove turns the package off");
    assert.ok(!fs.existsSync(claudeSkill("my-reviewer")), "remove unlinks the skill");
    assert.ok(fs.existsSync(path.join(packageDir, "package.config.json")), "remove leaves the workspace folder");
  }

  // --off leaves the package off; --id names it.
  {
    const folder = makeSkillFolder("Deploy Notes");
    const { status, receipt, output } = addJson(folder, "--id", "deploy-notes", "--off");
    assert.equal(status, 0, output);
    const config = JSON.parse(fs.readFileSync(path.join(roots.workspaceDir, "deploy-notes", "package.config.json"), "utf8"));
    const [resource] = config.resources;
    assert.equal(resource.invocation, "auto");
    assert.equal(resource.entrypoints, undefined);
    assert.ok(!registry().includes("deploy-notes"), "--off leaves the package off");
    assert.equal(receipt.package.on, false);
    assert.equal(receipt.package.status, "disabled");
    assert.deepEqual(receipt.applied, []);
    assert.equal(receipt.commands.inspect, "roborepo package inspect deploy-notes");

    // Without --id, a folder name is made into a slug.
    const slugged = addJson(makeSkillFolder("Weekly_Report"), "--off");
    assert.equal(slugged.status, 0, slugged.output);
    assert.equal(slugged.receipt.package.id, "weekly-report");
  }

  // A folder without SKILL.md is refused and writes nothing.
  {
    const empty = path.join(roots.tmp, "mine", "not-a-skill");
    fs.mkdirSync(empty, { recursive: true });
    const result = addJson(empty);
    assert.equal(result.status, 2, result.output);
    assert.match(result.stderr, /has no SKILL\.md/);
    assert.ok(!fs.existsSync(path.join(roots.workspaceDir, "not-a-skill")));
  }

  // A catalog that does not validate with the new package (its skill is another package's) leaves
  // no package folder.
  {
    const owner = path.join(roots.workspaceDir, "owner");
    fs.mkdirSync(path.join(owner, "skills", "claimed"), { recursive: true });
    fs.writeFileSync(path.join(owner, "skills", "claimed", "SKILL.md"), skillMd("claimed", "Owned elsewhere."));
    fs.writeFileSync(path.join(owner, "package.config.json"), JSON.stringify({
      schemaVersion: 1, id: "owner", label: "Owner", description: "Owns a skill.",
      presentation: { category: "added-skills" },
      resources: [{ type: "skill", id: "claimed", source: "skills/claimed", invocation: "auto", risk: "low" }],
    }));
    const result = addJson(makeSkillFolder("claimed"));
    assert.equal(result.status, 7, result.output);
    assert.match(result.stderr, /did not validate, so nothing was added/);
    assert.ok(!fs.existsSync(path.join(roots.workspaceDir, "claimed")), "the failed package folder is removed");
  }

  // A harness's own skill of the same name: enable leaves it in place, so a new skill by that name
  // would never load there. Every command that creates one refuses the name up front, writes
  // nothing, and leaves the harness's skill untouched.
  {
    const native = claudeSkill("house-style");
    fs.mkdirSync(native, { recursive: true });
    fs.writeFileSync(path.join(native, "SKILL.md"), skillMd("house-style", "The user's own."));
    const nativeBefore = treeHash(native);
    const folder = makeSkillFolder("house-style");
    const result = addJson(folder);
    assert.equal(result.status, 6, result.output);
    assert.match(result.stderr, /Claude Code \(.*house-style\) already has its own skill named house-style.*choose another name with --id/);
    assert.ok(!fs.existsSync(path.join(roots.workspaceDir, "house-style")), "a refused name writes nothing");

    // --id gets past it, as the message says.
    const renamed = addJson(folder, "--id", "house-style-team");
    assert.equal(renamed.status, 0, renamed.output);
    assert.equal(renamed.receipt.package.status, "enabled");

    // `package dev create` (what /skill-write runs) and `package dev add-skill` refuse it too.
    const created = cli("package", "dev", "create", "house-style", "--kind=auto-skill", "--workspace");
    assert.notEqual(created.status, 0, created.output);
    assert.match(created.stderr, /already has its own skill named house-style.*choose another package id/);
    assert.ok(!fs.existsSync(path.join(roots.workspaceDir, "house-style")), "dev create writes nothing");
    const addedSkill = cli("package", "dev", "add-skill", "house-style-team", "house-style");
    assert.notEqual(addedSkill.status, 0, addedSkill.output);
    assert.match(addedSkill.stderr, /already has its own skill named house-style.*choose another skill id/);
    assert.ok(!fs.existsSync(path.join(roots.workspaceDir, "house-style-team", "skills", "house-style")), "add-skill writes nothing");
    cli("package", "remove", "house-style-team");

    // A GitHub skill keeps the name its repo gives it, so it is still added and reported as not
    // applied in that harness, with the reason; `package status` agrees.
    const clash = makeRepo("native-clash", { "SKILL.md": skillMd("house-style", "A remote skill.") });
    const remote = addJson(clash.url, "--yes");
    assert.equal(remote.status, 0, remote.output);
    assert.equal(remote.receipt.package.status, "partial");
    assert.match(remote.receipt.package.reason, /^On for Codex\. Claude Code uses its own skill named house-style at /);
    assert.ok(remote.receipt.blocked.some((entry) => entry.harness === "claude" && /its own skill/.test(entry.reason)));
    assert.deepEqual(remote.receipt.notApplied, [`Claude Code uses its own skill named house-style at ${native}`], "Not applied gives the harness reason, not the probe detail");
    assert.equal(JSON.parse(cli("package", "status", "house-style", "--json").stdout).status, "partial", "package status agrees with the receipt");
    const printed = cli("add", "skill", clash.url, "--yes");
    assert.match(printed.stdout, /Not applied: +Claude Code uses its own skill named house-style at /, printed.stdout);
    assert.ok(!fs.lstatSync(native).isSymbolicLink(), "the native skill stays a real folder");
    assert.equal(treeHash(native), nativeBefore, "the native skill is untouched");
    cli("package", "remove", "house-style");

    // A harness entry that links to the user's own folder elsewhere is theirs too.
    const ownCopy = makeSkillFolder("linked-own");
    fs.symlinkSync(ownCopy, claudeSkill("linked-own"));
    const linked = addJson(makeSkillFolder("linked-own-src"), "--id", "linked-own");
    assert.equal(linked.status, 6, linked.output);
    assert.match(linked.stderr, /already has its own skill named linked-own/);
    assert.equal(fs.readlinkSync(claudeSkill("linked-own")), ownCopy, "the user's link is untouched");
  }

  // A copy that fails partway (a link to nothing) leaves no package folder behind.
  {
    const folder = makeSkillFolder("broken-link");
    fs.symlinkSync(path.join(roots.tmp, "nowhere"), path.join(folder, "dangling"));
    const result = addJson(folder);
    assert.equal(result.status, 7, result.output);
    assert.match(result.stderr, /could not copy .*nothing was added/);
    assert.ok(!fs.existsSync(path.join(roots.workspaceDir, "broken-link")), "the half-copied package folder is removed");
  }

  // Flags: a value flag with no value, and an unknown flag, are refused before anything is written.
  {
    const folder = makeSkillFolder("flag-check");
    for (const args of [["--id", "--off"], ["--of"], ["--command"], ["--id"], ["--package", "x"], ["--yes"], ["--off=false"]]) {
      const result = addJson(folder, ...args);
      assert.equal(result.status, 2, `${args.join(" ")} is refused\n${result.output}`);
    }
    assert.ok(!fs.existsSync(path.join(roots.workspaceDir, "true")) && !fs.existsSync(path.join(roots.workspaceDir, "flag-check")), "a refused flag writes nothing");
  }

  // A repo URL goes through source add and the install service, whose confirmation is the one
  // shown; a repo already added is reused.
  {
    const single = makeRepo("one-skill", { "SKILL.md": skillMd("remote-helper", "A remote skill.") });
    const unconfirmed = addJson(single.url);
    assert.equal(unconfirmed.status, 4, `an unverified install needs the service's confirmation\n${unconfirmed.output}`);
    assert.match(unconfirmed.stderr, /comes from an unverified source; review the contents and confirm to install/);
    assert.match(unconfirmed.stderr, /contains:/, "the install preview lists the contents first");
    assert.ok(!registry().includes("remote-helper"));

    const confirmed = addJson(single.url, "--yes");
    assert.equal(confirmed.status, 0, confirmed.output);
    assert.equal(confirmed.receipt.package.id, "remote-helper");
    assert.equal(confirmed.receipt.package.tab, "Remote");
    assert.equal(confirmed.receipt.package.status, "enabled");
    assert.equal(confirmed.receipt.installedFrom.revision, single.head);
    assert.ok(registry().includes("remote-helper"), "a URL add turns the package on");
    assert.ok(fs.lstatSync(claudeSkill("remote-helper")).isSymbolicLink());

    const several = makeRepo("two-skills", {
      "skills/alpha-tool/SKILL.md": skillMd("alpha-tool", "Alpha."),
      "skills/beta-tool/SKILL.md": skillMd("beta-tool", "Beta."),
    });
    const ambiguous = addJson(several.url, "--yes");
    assert.equal(ambiguous.status, 2, ambiguous.output);
    assert.match(ambiguous.stderr, /offers several skills; choose one with --package <id>: alpha-tool, beta-tool/);
    const chosen = addJson(several.url, "--package", "beta-tool", "--yes", "--off");
    assert.equal(chosen.status, 0, chosen.output);
    assert.equal(chosen.receipt.package.id, "beta-tool");
    assert.equal(chosen.receipt.package.on, false);
    assert.ok(!registry().includes("beta-tool"));

    const folderFlags = addJson(single.url, "--id", "renamed");
    assert.equal(folderFlags.status, 2, "--id is a folder-only flag");

    // A package that requires another from its repo: the receipt probes it with that requirement,
    // so an installed dependency is not reported as missing.
    const withDep = makeRepo("needs-dep", {
      "packages/dep-base/package.config.json": JSON.stringify({ schemaVersion: 1, id: "dep-base", label: "Dep Base", description: "Required.", presentation: { category: "integrations" }, resources: [{ type: "rules", harness: "claude", source: "rules.md" }] }),
      "packages/dep-base/rules.md": "## Dep base rules\n",
      "packages/dep-top/package.config.json": JSON.stringify({ schemaVersion: 1, id: "dep-top", label: "Dep Top", description: "Requires dep-base.", requires: ["dep-base"], presentation: { category: "integrations" }, resources: [{ type: "skill", id: "dep-top", source: "skills/dep-top", invocation: "auto", risk: "low" }] }),
      "packages/dep-top/skills/dep-top/SKILL.md": skillMd("dep-top", "Requires dep-base."),
    });
    const top = addJson(withDep.url, "--package", "dep-top", "--yes");
    assert.equal(top.status, 0, top.output);
    assert.equal(top.receipt.package.status, "enabled", top.output);
    assert.equal(top.receipt.package.reason, null, "an installed requirement is not reported as missing");

    // `add skill` offers only packages that hold a skill; a rules-only one is package install's.
    const rulesOnly = addJson(withDep.url, "--package", "dep-base", "--yes");
    assert.equal(rulesOnly.status, 2, rulesOnly.output);
    assert.match(rulesOnly.stderr, /does not offer dep-base; it offers: dep-top/);

    // A switch flag given a value is refused, so `--yes=false` cannot skip the confirmation.
    const declined = addJson(several.url, "--package", "alpha-tool", "--yes=false");
    assert.equal(declined.status, 2, declined.output);
    assert.ok(!registry().includes("alpha-tool"));

    // --off on a package already on leaves it on, and the receipt says so.
    const again = addJson(single.url, "--off", "--yes");
    assert.equal(again.status, 0, again.output);
    assert.equal(again.receipt.package.on, true, "the receipt reads the package's actual state");
    assert.ok(again.receipt.applied.includes("Claude Code skills"));

    // A harness link left pointing at a skill copy that is gone is not counted as applied.
    fs.rmSync(path.join(roots.stateRoot, "skills", "remote-helper"), { recursive: true, force: true });
    const stale = addJson(single.url, "--off", "--yes");
    assert.equal(stale.status, 0, stale.output);
    assert.ok(fs.lstatSync(claudeSkill("remote-helper")).isSymbolicLink(), "the stale link is still there");
    assert.ok(!stale.receipt.applied.includes("Claude Code skills"), "a link to a missing copy is not applied");

    const ssh = addJson("git@github.com:owner/repo.git");
    assert.equal(ssh.status, 2, ssh.output);
    assert.match(ssh.stderr, /unsupported repo URL/, "an SSH address gets the URL message, not a folder one");
  }

  // An apply that stops on an error (Codex's skills folder is a file) still prints the receipt,
  // with the error, and exits 1 as `package enable` does.
  {
    const codexSkills = path.join(roots.home, ".codex", "skills");
    fs.rmSync(codexSkills, { recursive: true, force: true });
    fs.writeFileSync(codexSkills, "not a folder");
    try {
      const result = addJson(makeSkillFolder("apply-fails"));
      assert.equal(result.status, 1, result.output);
      assert.equal(result.receipt.package.applyOk, false);
      assert.match(result.receipt.package.reason, /^apply-fails: /);
    } finally {
      fs.rmSync(codexSkills, { force: true });
    }
  }

  // Turning the package on fails after the copy (the registry cannot be written): the package is
  // kept, and the error says so and how to turn it on.
  {
    const registryFile = path.join(roots.stateRoot, "enabled-packages.json");
    const saved = fs.readFileSync(registryFile);
    fs.rmSync(registryFile);
    fs.mkdirSync(registryFile);
    try {
      const result = addJson(makeSkillFolder("enable-fails"));
      assert.equal(result.status, 6, result.output);
      assert.match(result.stderr, /added enable-fails to your workspace at .*, but could not turn it on/);
      assert.match(result.stderr, /roborepo package enable enable-fails/);
      assert.ok(fs.existsSync(path.join(roots.workspaceDir, "enable-fails", "package.config.json")), "the copied package is kept");
    } finally {
      fs.rmSync(registryFile, { recursive: true, force: true });
      fs.writeFileSync(registryFile, saved);
    }
  }

  // Bare `roborepo add` with nothing to ask is a usage error, and another kind is refused.
  {
    assert.equal(cli("add").status, 2);
    const rule = cli("add", "rule", "x");
    assert.equal(rule.status, 2);
    assert.match(rule.stderr, /only "skill" is supported/);
  }

  console.log("add-command-check passed");
} finally {
  roots.restore();
  roots.cleanup();
}
