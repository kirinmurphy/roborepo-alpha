#!/usr/bin/env node
// The folder picker's listing (GET /api/folders): folders only, sorted, hidden ones on request, Git
// folders marked; `~` and `..` resolve to one real folder; a relative path or a missing folder is
// refused with a reason; a path is used exactly as given, so a name ending in a space opens; and the
// path's segments start at `~` under home, a name starting with two dots included.
//
// The operating system's folder window (/api/folders/native): which command each OS runs, that it
// is unavailable over SSH or with no Linux display, that a chosen path, a cancel, and a failure each
// come back as themselves, and that only one window opens at a time. No real window opens here.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { listFolders, openNativeFolderDialog, pathCrumbs } from "../cli/portal-routes-folders.mjs";
import { nativeDialogCommand, runNativeDialog } from "../cli/native-folder-dialog.mjs";

// A spawned dialog that prints `stdout`, then exits with `code`, after `delayMs`.
function fakeSpawn({ stdout = "", stderr = "", code = 0, delayMs = 0 } = {}) {
  const spawnProcess = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => child.emit("close", null);
    setTimeout(() => {
      if (stdout) child.stdout.emit("data", stdout);
      if (stderr) child.stderr.emit("data", stderr);
      child.emit("close", code);
    }, delayMs);
    return child;
  };
  return { spawnProcess };
}

const home = fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-folders-route-"));
try {
  const projects = path.join(home, "projects");
  for (const dir of ["beta", "Alpha", "app/.git", ".hidden"]) fs.mkdirSync(path.join(projects, dir), { recursive: true });
  fs.writeFileSync(path.join(projects, "notes.txt"), "a file, never listed\n");

  const listed = await listFolders("~/projects", { home });
  assert.equal(listed.status, 200);
  assert.equal(listed.body.path, projects);
  assert.equal(listed.body.display, "~/projects");
  assert.equal(listed.body.parent, home);
  assert.deepEqual(listed.body.folders.map((folder) => folder.name), ["Alpha", "app", "beta"], "folders only, sorted, no hidden");
  assert.deepEqual(listed.body.folders.filter((folder) => folder.git).map((folder) => folder.name), ["app"]);
  assert.deepEqual(listed.body.crumbs, [{ name: "~", path: home }, { name: "projects", path: projects }]);

  assert.ok((await listFolders("~/projects", { home, hidden: true })).body.folders.some((folder) => folder.name === ".hidden"));
  assert.equal((await listFolders("", { home })).body.path, home, "an empty path opens home");
  assert.equal((await listFolders(`${projects}/beta/..`, { home })).body.path, projects, "a .. segment is resolved");

  const relative = await listFolders("projects", { home });
  assert.equal(relative.status, 400);
  assert.match(relative.body.error, /full path/);
  const missing = await listFolders(path.join(projects, "not-there"), { home });
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error, "That folder doesn't exist.");

  // A folder whose name ends in a space opens as itself.
  const spaced = path.join(projects, "spaced ");
  fs.mkdirSync(spaced);
  assert.equal((await listFolders(spaced, { home })).body.path, spaced);
  // A name starting with two dots is still under home.
  const dotted = path.join(home, "..notes");
  fs.mkdirSync(dotted);
  assert.equal((await listFolders(dotted, { home })).body.display, "~/..notes");
  assert.deepEqual(pathCrumbs(dotted, home).map((crumb) => crumb.name), ["~", "..notes"]);

  // Outside home, the segments start at the root.
  const outside = path.join(path.parse(home).root, "x", "y");
  assert.deepEqual(pathCrumbs(outside, home).map((crumb) => crumb.name), [path.parse(home).root, "x", "y"]);
  // Which window each OS opens, and when there is none.
  const has = (...names) => (name) => (names.includes(name) ? `/bin/${name}` : null);
  const mac = nativeDialogCommand({ start: projects, platform: "darwin", env: {}, which: has("osascript") });
  assert.equal(mac.command, "/bin/osascript");
  assert.deepEqual(mac.args.slice(-2), [projects, "Choose a folder"], "the folder is an argument, not script text");
  assert.ok(!mac.args.slice(0, -2).some((arg) => arg.includes(projects)));
  const win = nativeDialogCommand({ start: projects, platform: "win32", env: {}, which: has("powershell") });
  assert.equal(win.env.ROBOREPO_DIALOG_START, projects, "Windows gets the folder through the environment");
  assert.ok(win.args.includes("-STA"));
  const linuxEnv = { DISPLAY: ":0" };
  assert.ok(nativeDialogCommand({ start: projects, platform: "linux", env: linuxEnv, which: has("zenity", "kdialog") }).args.includes("--directory"), "zenity first");
  assert.equal(nativeDialogCommand({ start: projects, platform: "linux", env: linuxEnv, which: has("kdialog") }).command, "/bin/kdialog");
  assert.match(nativeDialogCommand({ start: projects, platform: "linux", env: linuxEnv, which: has() }).reason, /zenity nor kdialog/);
  assert.match(nativeDialogCommand({ start: projects, platform: "linux", env: {}, which: has("zenity") }).reason, /no desktop display/);
  assert.match(nativeDialogCommand({ start: projects, platform: "darwin", env: { SSH_CONNECTION: "1 2 3 4" }, which: has("osascript") }).reason, /SSH/);
  const off = nativeDialogCommand({ start: projects, platform: "darwin", env: { ROBOREPO_FOLDER_WINDOW: "off" }, which: has("osascript") });
  assert.equal(off.available, false, "ROBOREPO_FOLDER_WINDOW=off turns the window off");
  assert.match(off.reason, /turned off/);

  // What a finished window answers.
  const spec = { command: "dialog", args: [] };
  assert.deepEqual(await runNativeDialog(spec, fakeSpawn({ stdout: `${projects}/\n` })), { status: "chosen", path: projects }, "the trailing separator is dropped");
  assert.deepEqual(await runNativeDialog(spec, fakeSpawn({ code: 1 })), { status: "cancelled" });
  assert.deepEqual(await runNativeDialog(spec, fakeSpawn({ code: 0 })), { status: "cancelled" }, "an empty answer is a cancel");
  const macFailure = await runNativeDialog({ ...spec, cancelCodes: [] }, fakeSpawn({ code: 1, stderr: "execution error\n" }));
  assert.deepEqual(macFailure, { status: "failed", error: "execution error" }, "on macOS exit 1 is a failure, not a cancel");
  const slow = await runNativeDialog(spec, { ...fakeSpawn({ delayMs: 50 }), timeoutMs: 5 });
  assert.equal(slow.status, "failed");
  const throwingSpawn = { spawnProcess: () => { throw new Error("spawn EACCES"); } };
  assert.deepEqual(await runNativeDialog(spec, throwingSpawn), { status: "failed", error: "spawn EACCES" }, "a launch that throws reports its own error");

  // The route: a missing start opens at home, one window at a time, unavailable says why.
  const opened = [];
  const command = ({ start }) => ({ available: true, command: "dialog", args: [start] });
  const run = (dialog) => {
    opened.push(dialog.args[0]);
    return new Promise((resolve) => setTimeout(() => resolve({ status: "chosen", path: projects }), 20));
  };
  const first = openNativeFolderDialog(path.join(projects, "not-there"), { home, command, run });
  const second = await openNativeFolderDialog("~", { home, command, run });
  assert.deepEqual(second, { status: 409, body: { error: "A folder window is already open. Close it, then choose again.", alreadyOpen: true } });
  assert.deepEqual(await first, { status: 200, body: { path: projects } });
  assert.deepEqual(opened, [home], "a folder that doesn't exist opens the window at home");
  const cancelled = await openNativeFolderDialog("~/projects", { home, command, run: async () => ({ status: "cancelled" }) });
  assert.deepEqual(cancelled, { status: 200, body: { cancelled: true } });
  const unavailable = await openNativeFolderDialog("~", { home, command: () => ({ available: false, reason: "No display." }) });
  assert.deepEqual(unavailable, { status: 409, body: { error: "No display." } });

  console.log("portal-folders-route-check: ok");
} finally {
  fs.rmSync(home, { recursive: true, force: true });
}
