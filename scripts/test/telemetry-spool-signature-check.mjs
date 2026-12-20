import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spoolSignature } from "../cli/telemetry.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "spool-signature-"));
const spoolDir = path.join(root, "spool");
const file = path.join(spoolDir, "capture.jsonl");
const signature = () => spoolSignature(spoolDir);
try {
  const missing = signature();
  fs.mkdirSync(spoolDir);
  fs.writeFileSync(file, "first");
  const created = signature();
  assert.notEqual(created, missing, "the first capture changes it");
  assert.equal(signature(), created, "an unchanged spool keeps it");

  const stat = fs.statSync(file);
  fs.writeFileSync(file, "other");
  fs.utimesSync(file, stat.atime, stat.mtime);
  const edited = signature();
  assert.notEqual(edited, created, "a same-size edit with its mtime restored is seen");
  fs.renameSync(file, `${file}.old`);
  fs.writeFileSync(file, "other");
  const replaced = signature();
  assert.notEqual(replaced, edited, "an equal-sized replacement is seen");
  fs.rmSync(`${file}.old`);
  fs.renameSync(file, path.join(spoolDir, "renamed.jsonl"));
  const renamed = signature();
  assert.notEqual(renamed, replaced, "a rename is seen");
  fs.writeFileSync(path.join(spoolDir, "ignored.txt"), "ignored");
  assert.equal(signature(), renamed, "files that are not captures are ignored");

  const read = fs.readFileSync;
  try {
    fs.readFileSync = () => { throw new Error("the signature must not read file contents"); };
    assert.equal(signature(), renamed);
  } finally {
    fs.readFileSync = read;
  }

  fs.mkdirSync(path.join(spoolDir, "bad.jsonl"));
  const degraded = signature();
  assert.notEqual(degraded, renamed, "an unreadable entry is recorded");
  assert.equal(signature(), degraded, "and stays the same while it stays unreadable");
  fs.writeFileSync(file, "new");
  assert.notEqual(signature(), degraded, "other files are still watched beside it");
  assert.doesNotThrow(() => spoolSignature(path.join(spoolDir, "renamed.jsonl")), "an unreadable folder does not throw");
  console.log("telemetry spool signature checks passed");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
