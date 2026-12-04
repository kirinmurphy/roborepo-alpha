#!/usr/bin/env node
// The folder picker's listing (GET /api/folders): folders only, sorted, hidden ones on request, Git
// folders marked; `~` and `..` resolve to one real folder; a relative path or a missing folder is
// refused with a reason; a path is used exactly as given, so a name ending in a space opens; and the
// path's segments start at `~` under home, a name starting with two dots included.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { listFolders, pathCrumbs } from "../cli/portal-routes-folders.mjs";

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
  console.log("portal-folders-route-check: ok");
} finally {
  fs.rmSync(home, { recursive: true, force: true });
}
