#!/usr/bin/env node
// `roborepo maintenance stores` — listing, policy-driven reset, --all, and the --check mode doctor
// calls.
//
// Driven as a subprocess under a sandboxed ROBOREPO_STATE_ROOT, because the module resolves every
// store path from state-paths.mjs at import time.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
const cli = path.join(repoRoot, "scripts/cli/maintenance-stores.mjs");
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-stores-cli-"));
const MB = 1024 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;

try {
  // ---- Listing an empty state root still names every registered store ----
  const empty = run([]);
  assert.equal(empty.status, 0, "list succeeds against an empty state root");
  for (const id of ["developer-runtime-history", "telemetry-spool-claude"]) {
    assert.ok(empty.stdout.includes(id), `list names ${id}`);
  }
  assert.ok(empty.stdout.includes(tempRoot), "list reports the state root it inspected");

  // ---- An over-cap store is reported by --check and fixed by reset ----
  const spool = path.join(tempRoot, "telemetry", "spool", "claude.jsonl");
  writeOversizedLog(spool, 26 * MB);

  const failing = run(["--check"]);
  assert.equal(failing.status, 1, "--check exits non-zero when a store is over its cap");
  assert.ok(failing.stderr.includes("telemetry-spool-claude"), "--check names the offending store");
  assert.ok(failing.stderr.includes("maintenance stores reset"), "--check names the fix");

  const reset = run(["reset", "telemetry-spool-claude"]);
  assert.equal(reset.status, 0);
  assert.ok(reset.stdout.includes("removed"), "reset reports what it removed");
  assert.ok(fs.statSync(spool).size <= 25 * MB, "reset brings the store under its cap");
  assert.ok(fs.statSync(spool).size > 0, "reset never empties a store");

  assert.equal(run(["--check"]).status, 0, "--check passes once the store is back within policy");

  // ---- Reset on a store already within policy is a no-op, not an error ----
  const second = run(["reset", "telemetry-spool-claude"]);
  assert.equal(second.status, 0);
  assert.ok(second.stdout.includes("already within policy"), "a compliant store says so");

  // ---- --all clears outright, unlike a policy reset ----
  const before = fs.statSync(spool).size;
  assert.ok(before > 0);
  const cleared = run(["reset", "telemetry-spool-claude", "--all"]);
  assert.equal(cleared.status, 0);
  assert.ok(cleared.stdout.includes("cleared"), "--all reports a clear, not a trim");
  assert.ok(!fs.existsSync(spool), "--all removes the store outright");

  // ---- File-set stores reset by removing files ----
  const snapshots = path.join(tempRoot, "telemetry", "snapshots");
  fs.mkdirSync(snapshots, { recursive: true });
  for (let i = 0; i < 40; i += 1) {
    fs.writeFileSync(path.join(snapshots, `cfg_${i}.json`), JSON.stringify({ blob: "z".repeat(200_000) }));
  }
  const snapReset = run(["reset", "telemetry-snapshots"]);
  assert.equal(snapReset.status, 0);
  const remaining = fs.readdirSync(snapshots).filter((name) => name.endsWith(".json"));
  assert.ok(remaining.length > 0 && remaining.length < 40, "oldest snapshot files are removed");

  // ---- Browser evidence is listed with its bound, and counts only evidence files ----
  const evidence = path.join(tempRoot, "browser", "evidence");
  fs.mkdirSync(evidence, { recursive: true });
  fs.writeFileSync(path.join(evidence, "20261021T000000Z-abc123-1-screenshot.png"), "png");
  fs.writeFileSync(path.join(evidence, "20261021T000000Z-abc123-2-video.webm"), "webm");
  fs.writeFileSync(path.join(evidence, "notes.txt"), "not evidence");
  const listed = run([]);
  const evidenceBlock = listed.stdout.slice(listed.stdout.indexOf("browser-evidence"));
  assert.ok(listed.stdout.includes("browser-evidence"), "list names the browser evidence store");
  assert.match(evidenceBlock, /bound 14d \/ 250\.0MB/, "the evidence store reports both bounds");
  assert.match(evidenceBlock, /2 file\(s\)/, "the evidence count ignores non-evidence files");

  // ---- --dry-run previews a file-set reset and removes nothing ----
  const beforePreview = fs.readdirSync(snapshots).length;
  for (let i = 0; i < 40; i += 1) {
    fs.writeFileSync(path.join(snapshots, `extra_${i}.json`), JSON.stringify({ blob: "z".repeat(200_000) }));
  }
  const snapPreview = run(["reset", "telemetry-snapshots", "--dry-run"]);
  assert.equal(snapPreview.status, 0);
  assert.match(snapPreview.stdout, /would remove \d+ file\(s\).*dry run, nothing removed/, "a file-set preview says what would go");
  assert.equal(fs.readdirSync(snapshots).length, beforePreview + 40, "a dry run removes no file");
  const logPreview = run(["reset", "telemetry-spool-claude", "--all", "--dry-run"]);
  assert.match(logPreview.stdout, /would clear nothing \(absent\)/, "a log --all preview reports what it would clear");

  // ---- The scratch store: a folder set judged by the newest change inside each folder ----
  const scratch = path.join(tempRoot, "scratch");
  const outside = path.join(tempRoot, "outside-target");
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(outside, "keep.txt"), "must survive");
  const old = new Date(Date.now() - 30 * DAY_MS);
  const oldFolder = makeFolder("old-plan", old);
  makeFolder("recent-topic", new Date());
  const nestedFolder = makeFolder("old-folder-new-file", old);
  // A file edited deep inside an old folder: the folder's own time does not move with it.
  const nestedFile = path.join(nestedFolder, "deep", "notes.md");
  fs.mkdirSync(path.dirname(nestedFile));
  fs.writeFileSync(nestedFile, "still in use");
  fs.utimesSync(path.join(nestedFolder, "deep"), old, old);
  fs.utimesSync(nestedFolder, old, old);
  fs.symlinkSync(outside, path.join(scratch, "link-out"));

  const scratchPreview = run(["reset", "scratch", "--dry-run"]);
  assert.equal(scratchPreview.status, 0);
  assert.match(scratchPreview.stdout, /would remove 1 folder\(s\) \(age\)/, "only the old folder would go");
  assert.match(scratchPreview.stdout, /old-plan/);
  assert.doesNotMatch(scratchPreview.stdout, /old-folder-new-file|recent-topic|link-out/, "folders with recent content are kept");
  assert.ok(fs.existsSync(oldFolder), "a dry run removes nothing");

  const allPreview = run(["reset", "scratch", "--all", "--dry-run"]);
  for (const name of ["old-plan", "recent-topic", "old-folder-new-file", "link-out"]) {
    assert.match(allPreview.stdout, new RegExp(name), `--all --dry-run lists ${name}`);
  }
  assert.match(allPreview.stdout, /would clear 4 entries/);
  assert.equal(fs.readdirSync(scratch).length, 4, "--all --dry-run removes nothing");

  const scratchReset = run(["reset", "scratch"]);
  assert.equal(scratchReset.status, 0);
  assert.match(scratchReset.stdout, /removed 1 folder\(s\)/);
  assert.deepEqual(fs.readdirSync(scratch).sort(), ["link-out", "old-folder-new-file", "recent-topic"], "the reset removes exactly the old folder");
  assert.ok(fs.existsSync(nestedFile), "a recently edited nested file keeps its folder");
  assert.equal(fs.readFileSync(path.join(outside, "keep.txt"), "utf8"), "must survive", "a link's target is never touched");

  const scratchListed = run([]);
  assert.match(scratchListed.stdout.slice(scratchListed.stdout.indexOf("Agent scratch") - 200), /3 folder\(s\)/, "list counts scratch folders");

  // An old top-level link is selected by age like a folder, and removed as a link: its target
  // outside the store survives.
  const oldLink = path.join(scratch, "old-link-out");
  fs.symlinkSync(outside, oldLink);
  fs.lutimesSync(oldLink, old, old);
  const oldLinkReset = run(["reset", "scratch"]);
  assert.equal(oldLinkReset.status, 0, oldLinkReset.stderr);
  assert.match(oldLinkReset.stdout, /removed 1 folder\(s\) \(age\)/, "the old link is selected by age");
  assert.throws(() => fs.lstatSync(oldLink), { code: "ENOENT" }, "the old link is removed");
  assert.equal(fs.readFileSync(path.join(outside, "keep.txt"), "utf8"), "must survive", "removing an old link leaves its target");
  assert.deepEqual(fs.readdirSync(scratch).sort(), ["link-out", "old-folder-new-file", "recent-topic"], "only the old link goes");

  // Nor is a file set's: the CI records folder is writable from an agent's sandbox.
  const linkedFiles = path.join(tempRoot, "linked-files");
  fs.mkdirSync(linkedFiles);
  fs.writeFileSync(path.join(linkedFiles, "old.json"), "{}");
  fs.utimesSync(path.join(linkedFiles, "old.json"), old, old);
  const ciStore = path.join(path.dirname(scratch), "delivery", "ci");
  fs.mkdirSync(path.dirname(ciStore), { recursive: true });
  fs.symlinkSync(linkedFiles, ciStore);
  assert.match(run(["reset", "delivery-ci-records", "--dry-run"]).stdout, /is a link, not a real folder/);
  assert.match(run(["reset", "delivery-ci-records"]).stderr, /it is a link, not a real folder/);
  assert.deepEqual(fs.readdirSync(linkedFiles), ["old.json"], "a linked file set is not pruned through");

  // Over its cap, --check names the link and the command that removes it, never the reset that refuses.
  assert.equal(run(["reset", "telemetry-snapshots"]).status, 0);
  fs.truncateSync(path.join(linkedFiles, "old.json"), 6 * MB);
  const linkedCheck = run(["--check"]);
  assert.equal(linkedCheck.status, 1, "--check still fails for a linked store over its cap");
  assert.ok(linkedCheck.stderr.includes(`${ciStore} is a link`), `--check names the link: ${linkedCheck.stderr}`);
  assert.doesNotMatch(linkedCheck.stderr, /stores reset/, "--check does not advise a reset that refuses");
  const advised = linkedCheck.stderr.match(/remove only the link: (.+)/)[1];
  const runAdvised = () => spawnSync("sh", ["-c", advised], { encoding: "utf8" });
  assert.equal(runAdvised().status, 0);
  assert.throws(() => fs.lstatSync(ciStore), { code: "ENOENT" }, "the advised command removes the link");
  // Run again after a CI wait made the folder anew, it must not take the new records with it.
  fs.mkdirSync(ciStore);
  fs.writeFileSync(path.join(ciStore, "new.json"), "{}");
  assert.notEqual(runAdvised().status, 0, "the advised command refuses a real folder");
  assert.deepEqual(fs.readdirSync(ciStore), ["new.json"], "and keeps its records");
  fs.rmSync(ciStore, { recursive: true });
  assert.deepEqual(fs.readdirSync(linkedFiles), ["old.json"], "and leaves the folder it pointed to");
  assert.equal(run(["--check"]).status, 0, "--check passes once the link is gone");

  // A store root replaced by a link is never pruned through.
  const linkedTarget = path.join(tempRoot, "linked-target");
  fs.mkdirSync(path.join(linkedTarget, "old"), { recursive: true });
  fs.utimesSync(path.join(linkedTarget, "old"), old, old);
  fs.mkdirSync(path.join(linkedTarget, "new"));
  const realScratch = path.join(tempRoot, "scratch-real");
  fs.renameSync(scratch, realScratch);
  fs.symlinkSync(linkedTarget, scratch);
  const linkedPreview = run(["reset", "scratch", "--dry-run"]);
  assert.match(linkedPreview.stdout, /is a link, not a real folder; a reset would refuse it/, "the preview matches the refusing reset");
  assert.doesNotMatch(linkedPreview.stdout, /would remove 1/, "the preview does not list the link target's folders");
  const linkedAllPreview = run(["reset", "scratch", "--all", "--dry-run"]);
  assert.match(linkedAllPreview.stdout, /would remove only the link/, "--all --dry-run says only the link goes");
  const linkedReset = run(["reset", "scratch"]);
  assert.equal(linkedReset.status, 0);
  assert.match(linkedReset.stderr, /not a real folder/, "the refusal is reported");
  assert.ok(fs.existsSync(path.join(linkedTarget, "old")), "a linked store root's target is not pruned");
  fs.unlinkSync(scratch);
  fs.renameSync(realScratch, scratch);

  // An overage held in a folder changed in the last hour is a hint, not a failure, and a reset
  // leaves it; once the folder is quiet, --check fails and the reset removes it. The dry-run case
  // above left the snapshot store over its cap, so it is reset first to isolate the scratch store.
  assert.equal(run(["reset", "telemetry-snapshots"]).status, 0);
  const busy = sparseFolder("busy-writer", new Date());
  const sparedCheck = run(["--check"]);
  assert.equal(sparedCheck.status, 0, `--check passes while the overage is in a recently changed folder: ${sparedCheck.stderr}`);
  assert.match(sparedCheck.stdout, /hint: scratch is .* changed in the last hour/, "--check names the spared overage");
  assert.match(run(["reset", "scratch", "--dry-run"]).stdout, /over its cap, but a reset can remove none of it.*; nothing would be removed/, "the preview says the overage is kept");
  assert.equal(run(["reset", "scratch"]).status, 0);
  assert.ok(fs.existsSync(busy), "a reset leaves the recently changed folder");

  // Mixed: a quiet folder beside the busy one is removable, so --check fails and names the reset,
  // which removes the quiet folder; what remains is all spared and is a hint again.
  const quietAt = new Date(Date.now() - 2 * 60 * 60 * 1000);
  const quietSibling = path.join(scratch, "quiet-sibling");
  fs.mkdirSync(quietSibling);
  fs.writeFileSync(path.join(quietSibling, "notes.md"), "done");
  fs.utimesSync(path.join(quietSibling, "notes.md"), quietAt, quietAt);
  fs.utimesSync(quietSibling, quietAt, quietAt);
  const mixedCheck = run(["--check"]);
  assert.equal(mixedCheck.status, 1, "--check fails while a reset could remove a quiet folder");
  assert.match(mixedCheck.stderr, /run: roborepo maintenance stores reset scratch/);
  assert.equal(run(["reset", "scratch"]).status, 0);
  assert.ok(!fs.existsSync(quietSibling) && fs.existsSync(busy), "the reset removes the quiet folder and spares the busy one");
  const afterMixed = run(["--check"]);
  assert.equal(afterMixed.status, 0);
  assert.match(afterMixed.stdout, /hint: scratch .* a reset can remove none of it: it is in folders changed in the last hour/);

  fs.utimesSync(path.join(busy, "sparse.bin"), quietAt, quietAt);
  fs.utimesSync(busy, quietAt, quietAt);
  const quietCheck = run(["--check"]);
  assert.equal(quietCheck.status, 1, "--check fails once the folder holding the overage is quiet");
  assert.match(quietCheck.stderr, /fail: scratch .* over its 500\.0MB cap/);
  assert.equal(run(["reset", "scratch"]).status, 0);
  assert.ok(!fs.existsSync(busy), "the reset removes the quiet over-cap folder");
  assert.equal(run(["--check"]).status, 0);

  assert.equal(run(["reset", "scratch", "--all"]).status, 0);
  assert.ok(!fs.existsSync(scratch), "--all clears the scratch store");
  assert.equal(fs.readFileSync(path.join(outside, "keep.txt"), "utf8"), "must survive", "--all removes the link, not its target");

  // ---- Bad input is rejected with usage, not a stack trace ----
  const unknown = run(["reset", "not-a-store"]);
  assert.equal(unknown.status, 2, "an unknown store id exits 2");
  assert.ok(unknown.stderr.includes("known:"), "the error lists the valid ids");

  const badSub = run(["frobnicate"]);
  assert.equal(badSub.status, 2, "an unknown subcommand exits 2");
  assert.ok(badSub.stderr.includes("usage:"), "the error shows usage");

  console.log("ok: maintenance stores (list, reset, --all, --dry-run, --check, scratch folder set)");
} finally {
  fs.rmSync(tempRoot, { recursive: true, force: true });
}

function makeFolder(name, at) {
  const folder = path.join(tempRoot, "scratch", name);
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, "file.txt");
  fs.writeFileSync(file, name);
  fs.utimesSync(file, at, at);
  fs.utimesSync(folder, at, at);
  return folder;
}

// A scratch folder holding one sparse 600 MB file (over the 500 MB cap alone), last changed `at`.
function sparseFolder(name, at) {
  const folder = path.join(tempRoot, "scratch", name);
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, "sparse.bin");
  fs.writeFileSync(file, "");
  fs.truncateSync(file, 600 * MB);
  fs.utimesSync(file, at, at);
  fs.utimesSync(folder, at, at);
  return folder;
}

function run(args) {
  return spawnSync(process.execPath, [cli, ...args], {
    env: { ...process.env, ROBOREPO_STATE_ROOT: tempRoot },
    encoding: "utf8",
  });
}

// Chronological records, so trimming the oldest is meaningful rather than arbitrary.
function writeOversizedLog(filePath, targetBytes) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const handle = fs.openSync(filePath, "w");
  try {
    let written = 0;
    let i = 0;
    while (written < targetBytes) {
      const line = JSON.stringify({
        ts: new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString(),
        pad: "x".repeat(4000),
      }) + "\n";
      fs.writeSync(handle, line);
      written += Buffer.byteLength(line, "utf8");
      i += 1;
    }
  } finally {
    fs.closeSync(handle);
  }
}
