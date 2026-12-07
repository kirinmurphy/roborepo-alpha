#!/usr/bin/env node
// A retired provider's leftovers are reported, never touched: only RoboRepo-owned files are
// listed, the user's own files next to them are not, and nothing is deleted.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { findRetiredHarnessLeftovers, leftoverHints } from "../cli/retired-harness-leftovers.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "retired-leftovers-"));
try {
  const homeDir = path.join(tmp, "home");
  const skillCache = path.join(tmp, "state", "skills");
  const checkout = path.join(tmp, "checkout");
  fs.mkdirSync(path.join(skillCache, "code-style"), { recursive: true });
  const opts = { homeDir, skillCache, checkout };

  assert.deepEqual(findRetiredHarnessLeftovers(opts), [], "a machine that never had the provider reports nothing");

  const gemini = path.join(homeDir, ".gemini");
  fs.mkdirSync(path.join(gemini, "skills", "own-skill"), { recursive: true });
  fs.mkdirSync(path.join(gemini, "policies"), { recursive: true });
  fs.writeFileSync(path.join(gemini, "settings.json"), "{}\n");
  fs.writeFileSync(path.join(gemini, "GEMINI.md"), "mine\n");
  fs.writeFileSync(path.join(gemini, "policies", "mine.toml"), "x\n");
  assert.deepEqual(findRetiredHarnessLeftovers(opts), [], "the user's own files are never listed");

  fs.writeFileSync(path.join(gemini, "MANAGED_BY_ROBOREPO.md"), "managed\n");
  fs.writeFileSync(path.join(gemini, "policies", "generated-permissions.toml"), "rules\n");
  fs.symlinkSync(path.join(skillCache, "code-style"), path.join(gemini, "skills", "code-style"));
  fs.symlinkSync(path.join(tmp, "elsewhere"), path.join(gemini, "skills", "user-link"));

  const [found, ...rest] = findRetiredHarnessLeftovers(opts);
  assert.equal(rest.length, 0);
  assert.equal(found.id, "gemini");
  assert.deepEqual(
    found.paths.map((p) => path.relative(gemini, p)).sort(),
    ["MANAGED_BY_ROBOREPO.md", path.join("policies", "generated-permissions.toml"), path.join("skills", "code-style")].sort(),
  );

  const [hint] = leftoverHints([found]);
  assert.match(hint, /no longer manages/);
  assert.match(hint, /Nothing is removed automatically/);
  assert.match(hint, /harness withdraw gemini/);

  for (const p of [...found.paths, path.join(gemini, "GEMINI.md"), path.join(gemini, "settings.json"), path.join(gemini, "skills", "user-link")]) {
    assert.ok(fs.existsSync(p) || fs.lstatSync(p, { throwIfNoEntry: false }), `${p} is untouched`);
  }
  console.log("retired-harness-leftovers-check: ok");
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
