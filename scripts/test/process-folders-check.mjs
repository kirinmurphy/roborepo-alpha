#!/usr/bin/env node
// Listing every process's working folder parses lsof's field output and reports unknown as null.
import assert from "node:assert/strict";
import { processWorkingFolders } from "../../modules/developer-runtime/process-folders.mjs";

const output = ["p1", "fcwd", "n/", "p2", "fcwd", "n/Users/me/repo", "p3", "fcwd", "n/Users/me/repo", "p4", "fcwd", "nnot-a-path", ""].join("\n");
assert.deepEqual(await processWorkingFolders({ platform: "darwin", run: async () => output }), ["/", "/Users/me/repo"],
  "folders are read from n lines, deduplicated, and only absolute paths count");
assert.equal(await processWorkingFolders({ platform: "darwin", run: async () => null }), null, "a failed lsof call is unknown");
assert.equal(await processWorkingFolders({ platform: "win32", run: async () => output }), null, "without lsof the answer is unknown");

console.log("process-folders-check: ok");
