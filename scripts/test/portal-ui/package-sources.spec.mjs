// Package sources and installs on the Agents page, against the real hermetic server, alternating
// with `roborepo package ...` on the same state root: each step one surface takes shows in the
// other. One lifecycle: add a folder source and a GitHub source (CLI, a file:// fixture), a
// confirmed install, enable, a new upstream commit, refresh, update, remove, and removing both
// sources. A plan that changed after its preview is refused in portal-package-routes-check.mjs.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test, expect } from "@playwright/test";
import { pickFolder, portalToken } from "./helpers.mjs";
import { addFolderSource } from "../fixtures/package-sources.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const cliEnv = JSON.parse(process.env.PORTAL_UI_CLI_ENV || "null");
// Records an older-style folder source on the hermetic server's state, which `source add` no
// longer creates.
const folderSourceEnv = { ...process.env, ...cliEnv };
let tmp;

function cli(...args) {
  const result = spawnSync(process.execPath, [path.join(repoRoot, "scripts", "cli", "main.mjs"), ...args], { env: { ...process.env, ...cliEnv }, encoding: "utf8" });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function cliJson(...args) {
  const result = cli(...args, "--json");
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout);
}

function fixtureGit(cwd, ...args) {
  const result = spawnSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
  return result.stdout.trim();
}

const manifest = (id, label) => JSON.stringify({
  schemaVersion: 1,
  id,
  label,
  description: `${label} fixture.`,
  presentation: { category: "integrations" },
  resources: [{ type: "rules", harness: "claude", source: "rules.md" }],
});

function commit(dir, files) {
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
  fixtureGit(dir, "add", "-A");
  fixtureGit(dir, "commit", "-q", "-m", "fixture");
  return fixtureGit(dir, "rev-parse", "HEAD");
}

const listed = (id) => cliJson("package", "list").packages.find((row) => row.id === id);
const sourceRow = (page, id) => page.locator(`.source-card[data-source-id="${id}"]`);
// A source card's group switch, which turns all its packages on or off.
const groupSwitch = (page, id) => sourceRow(page, id).locator(".panel-head config-toggle").getByRole("checkbox");
// A repo's skills that are on, listed above the row counting the ones that are off, and that
// row's folded list.
const onRows = (page, id) => sourceRow(page, id).locator('[data-slot="items"] > config-item');
const offSummary = (page, id) => sourceRow(page, id).locator(".source-more");
const offList = (page, id) => sourceRow(page, id).locator(".source-more-list");
// Remove sits in the three-dot menu right of a source's switch, named "<name> actions".
const removeFromMenu = async (scope, name) => {
  await scope.getByRole("button", { name: `${name} actions` }).click();
  await scope.getByRole("button", { name: "Remove", exact: true }).click();
};
const card = (page, label) => page.locator(".item").filter({ has: page.locator(".item-label", { hasText: label }) });
const dialog = (page) => page.locator("#package-action-modal");

test.beforeAll(() => {
  test.skip(!cliEnv, "needs PORTAL_UI_CLI_ENV from run.mjs");
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "portal-ui-packages-"));
});

// Removes installs, then sources, that a test added to the shared hermetic machine. Each removal
// may find nothing left to remove, so this is safe after a test that passed or failed anywhere.
function removeOwned({ packages = [], sources = [] }) {
  for (const id of packages) cli("package", "remove", id);
  for (const id of sources) cli("package", "source", "remove", id, "--keep-installed");
}

// A failed lifecycle test leaves its sources registered, and a retry runs against the same server,
// where adding them again would be refused. So they go before the fixture files they point at.
test.afterAll(() => {
  if (!cliEnv) return;
  for (const id of ["uiownpkg", "uiownpkg2"]) fs.rmSync(path.join(cliJson("package", "source", "info", "local").location, id), { recursive: true, force: true });
  removeOwned({ packages: ["uitool", "uifolderpkg", "uiextra", "uiextratwo", "uiextrathree"], sources: ["uiteam", "uifolder", "uiextra"] });
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
});

test("package sources and installs agree between the portal and the CLI", async ({ page }) => {
  test.setTimeout(120_000);
  const folder = path.join(tmp, "ui-folder");
  fs.mkdirSync(path.join(folder, "uifolderpkg"), { recursive: true });
  fs.writeFileSync(path.join(folder, "uifolderpkg", "package.config.json"), manifest("uifolderpkg", "UI Folder Pkg"));
  fs.writeFileSync(path.join(folder, "uifolderpkg", "rules.md"), "## UI folder pkg\n");
  const repo = path.join(tmp, "ui-team");
  fs.mkdirSync(repo, { recursive: true });
  fixtureGit(repo, "init", "-q");
  const first = commit(repo, { "packages/uitool/package.config.json": manifest("uitool", "UI Tool"), "packages/uitool/rules.md": "## UI tool v1\n" });

  // System is the built-in library itself, so it lists no sources. Once the workspace holds a
  // skill, Local lists it on the workspace card, with no add and no toolbar: Local is one folder.
  const workspacePackages = cliJson("package", "source", "info", "local").location;
  fs.mkdirSync(path.join(workspacePackages, "uiownpkg"), { recursive: true });
  fs.writeFileSync(path.join(workspacePackages, "uiownpkg", "package.config.json"), manifest("uiownpkg", "UI Own Pkg"));
  fs.writeFileSync(path.join(workspacePackages, "uiownpkg", "rules.md"), "## UI own\n");
  fs.mkdirSync(path.join(workspacePackages, "uiownpkg2"), { recursive: true });
  fs.writeFileSync(path.join(workspacePackages, "uiownpkg2", "package.config.json"), manifest("uiownpkg2", "UI Own Pkg Two"));
  fs.writeFileSync(path.join(workspacePackages, "uiownpkg2", "rules.md"), "## UI own two\n");
  await page.goto("/agents");
  await expect(page.getByRole("tablist", { name: "Package tabs" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Sources" })).toHaveCount(0);
  await page.getByRole("tab", { name: /Local/ }).click();
  await expect(page.locator(".sources-onboarding")).toHaveCount(0);
  await expect(sourceRow(page, "local").locator(".item-label")).toHaveText(["UI Own Pkg", "UI Own Pkg Two"]);
  await expect(page.locator(".sources-toolbar")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Add a Folder" })).toHaveCount(0);
  // Two skills, yet no group switch: the workspace's skills are switched one at a time.
  await expect(sourceRow(page, "local").locator(".panel-head config-toggle")).toHaveCount(0);
  // The workspace card is titled by its folder; its menu holds Move instead of Remove.
  const workspaceTitle = sourceRow(page, "local").locator(".source-title h2");
  await expect(workspaceTitle).toHaveText(/^(~|\/)/);
  const workspaceMenu = sourceRow(page, "local").getByRole("button", { name: `${await workspaceTitle.textContent()} actions` });
  await workspaceMenu.click();
  const moveAction = sourceRow(page, "local").getByRole("button", { name: "Move to Another Folder" });
  await expect(moveAction).toBeVisible();
  await expect(sourceRow(page, "local").getByRole("button", { name: "Remove", exact: true })).toHaveCount(0);
  // Escape from an action closes the menu and hands focus back to its trigger.
  await moveAction.focus();
  await page.keyboard.press("Escape");
  await expect(moveAction).toBeHidden();
  await expect(workspaceMenu).toBeFocused();

  // No new folder source can be added (the CLI and route checks cover the refusal). One recorded
  // earlier is listed so it can be removed: titled by its path and, being outside Git, with no backup line.
  addFolderSource(folderSourceEnv, "uifolder", folder);
  await page.reload();
  await page.getByRole("tab", { name: /Local/ }).click();
  await expect(sourceRow(page, "uifolder").locator(".source-title h2")).toHaveText(/ui-folder$/);
  await expect(sourceRow(page, "uifolder").locator(".source-backup")).toHaveCount(0);
  // Once the folder is a Git repo, its card shows what Git says: one untracked package folder is one
  // uncommitted change, a risk the line marks.
  fixtureGit(folder, "init", "-q");
  await page.reload();
  await page.getByRole("tab", { name: /Local/ }).click();
  await expect(sourceRow(page, "uifolder").locator(".source-backup")).toHaveText("1 uncommitted change");
  await expect(sourceRow(page, "uifolder").locator(".source-backup")).toHaveClass(/at-risk/);
  fs.rmSync(path.join(folder, ".git"), { recursive: true, force: true });

  // CLI: add the GitHub source. The portal shows it after a reload, with its package on Remote.
  expect(cli("package", "source", "add", pathToFileURL(repo).href, "--id", "uiteam").status).toBe(0);
  await page.reload();
  await expect(sourceRow(page, "uiteam")).toHaveCount(0);
  await page.getByRole("tab", { name: /Remote/ }).click();
  await expect(sourceRow(page, "uiteam")).toBeVisible();
  await expect(sourceRow(page, "uifolder")).toHaveCount(0);
  // A repo with one package: a header names the repo, with no group switch for its one row.
  await expect(sourceRow(page, "uiteam").locator(".item")).toHaveCount(1);
  await expect(sourceRow(page, "uiteam").locator(".panel-head h2")).toHaveText("uiteam");
  await expect(sourceRow(page, "uiteam").locator(".panel-head config-toggle")).toHaveCount(0);
  const tool = card(page, "UI Tool");
  await expect(sourceRow(page, "uiteam")).toContainText("UI Tool");
  // Not installed yet, it has its switch, off, and no Install button: switching it on installs it.
  await expect(tool.getByRole("checkbox", { name: "UI Tool" })).not.toBeChecked();
  await expect(tool.getByRole("button", { name: "Install UI Tool" })).toHaveCount(0);

  // Portal: switching it on installs it at the source's current commit and turns it on. A local
  // fixture repo is outside the trusted catalog, so the install preview shows its warning first, as
  // the CLI asks; cancelling flips the switch back with nothing installed. The hermetic machine has
  // no harness installed, so nothing reaches harness files here; portal-package-routes-check.mjs
  // asserts the re-apply.
  const second = commit(repo, { "packages/uitool/rules.md": "## UI tool v2\n" });
  expect(cli("package", "source", "refresh", "uiteam").status).toBe(0);
  await page.reload();
  // The switch's input is visually hidden behind its track, as on every Agents row.
  await tool.getByRole("checkbox", { name: "UI Tool" }).dispatchEvent("click");
  await expect(dialog(page).locator('[data-slot="warning"]')).toContainText("not in RoboRepo's trusted catalog");
  await dialog(page).getByRole("button", { name: "Cancel" }).click();
  await expect(tool.getByRole("checkbox", { name: "UI Tool" })).not.toBeChecked();
  expect(listed("uitool")?.installed).toBeFalsy();
  await tool.getByRole("checkbox", { name: "UI Tool" }).dispatchEvent("click");
  await dialog(page).getByRole("button", { name: "Install and Turn On", exact: true }).click();
  await expect.poll(() => listed("uitool")?.active).toBe(true);
  expect(listed("uitool")).toMatchObject({ installed: true, revision: second });
  await expect(tool.getByRole("checkbox", { name: "UI Tool" })).toBeChecked();
  expect(first).not.toBe(second);
  // The card keeps the commit out of the way.
  await expect(tool.locator(".item-revision")).toBeHidden();

  // CLI: a new upstream commit and a refresh. The portal offers Update; confirming re-applies it.
  const third = commit(repo, { "packages/uitool/rules.md": "## UI tool v3\n" });
  expect(cli("package", "source", "refresh", "uiteam").status).toBe(0);
  await page.reload();
  await tool.getByRole("button", { name: "Update UI Tool" }).click();
  await expect(dialog(page)).toContainText(`${second.slice(0, 12)} → ${third.slice(0, 12)}`);
  await expect(dialog(page)).toContainText("rules.md");
  // While the dialog is open, the CLI moves the installed revision, and the repo gains another
  // commit. Confirming is refused and the dialog shows the current change: from what is installed
  // now to the newest commit, never back to the stale one it showed. Confirming again moves there.
  const fourth = commit(repo, { "packages/uitool/rules.md": "## UI tool v4\n" });
  expect(cli("package", "source", "refresh", "uiteam").status).toBe(0);
  expect(cli("package", "update", "uitool", "--yes").status).toBe(0);
  const fifth = commit(repo, { "packages/uitool/rules.md": "## UI tool v5\n" });
  await dialog(page).getByRole("button", { name: "Update", exact: true }).click();
  await expect(dialog(page)).toContainText(`now installed at ${fourth.slice(0, 12)}`);
  await expect(dialog(page)).toContainText(`${fourth.slice(0, 12)} → ${fifth.slice(0, 12)}`);
  expect(cliJson("package", "source", "list").find((source) => source.id === "uiteam").revision).toBe(fifth);
  await dialog(page).getByRole("button", { name: "Update", exact: true }).click();
  await expect(dialog(page)).toBeHidden();
  expect(listed("uitool")).toMatchObject({ revision: fifth, active: true });

  // CLI: remove it. The source still offers it, so the portal shows its switch, off.
  expect(cli("package", "remove", "uitool").status).toBe(0);
  await page.reload();
  await expect(tool.getByRole("checkbox", { name: "UI Tool" })).not.toBeChecked();
  expect(listed("uitool")).toMatchObject({ installed: false, active: false });

  // Portal: a turn-on that fails after the install redraws the row, so its error shows on the
  // sources status line instead, and the package stays installed and off.
  await page.route("**/api/config/packages", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    return route.fulfill({ status: 500, json: { ok: false, error: "turn-on refused for the test" } });
  });
  await tool.getByRole("checkbox", { name: "UI Tool" }).dispatchEvent("click");
  await dialog(page).getByRole("button", { name: "Install and Turn On", exact: true }).click();
  await expect(page.locator(".sources-status")).toHaveText(/Installed, but turning it on failed: turn-on refused for the test/);
  await page.unroute("**/api/config/packages");
  await expect(tool.getByRole("checkbox", { name: "UI Tool" })).not.toBeChecked();
  expect(listed("uitool")).toMatchObject({ installed: true, active: false });
  expect(cli("package", "remove", "uitool").status).toBe(0);
  await page.reload();

  // The folder's package is on Local with its switch: a folder package is used in place, so its
  // switch installs it, as `roborepo package enable` does, and it has no Install.
  await page.getByRole("tab", { name: /Local/ }).click();
  const folderCard = card(page, "UI Folder Pkg");
  await expect(folderCard.getByRole("checkbox", { name: "UI Folder Pkg" })).toHaveCount(1);
  await expect(folderCard.getByRole("button", { name: "Install UI Folder Pkg" })).toHaveCount(0);

  // Portal: turn the folder package on. Inside a source's card its switch is its one control.
  await folderCard.getByRole("checkbox", { name: "UI Folder Pkg" }).dispatchEvent("click");
  await expect.poll(() => listed("uifolderpkg")?.active).toBe(true);
  await expect(folderCard.getByRole("button", { name: "Remove UI Folder Pkg" })).toHaveCount(0);

  // Portal: add a second GitHub source, follow a new commit, turn all its packages on with its group
  // switch, and remove it with its packages.
  const extra = path.join(tmp, "ui-extra");
  fs.mkdirSync(extra, { recursive: true });
  fixtureGit(extra, "init", "-q");
  commit(extra, {
    "packages/uiextra/package.config.json": manifest("uiextra", "UI Extra"),
    "packages/uiextra/rules.md": "## UI extra v1\n",
    "packages/uiextratwo/package.config.json": manifest("uiextratwo", "UI Extra Two"),
    "packages/uiextratwo/rules.md": "## UI extra two\n",
  });
  // Remote's add refuses a folder with the CLI's message.
  await page.getByRole("tab", { name: /Remote/ }).click();
  await page.getByRole("button", { name: "Add Skills from GitHub" }).click();
  await page.getByLabel("GitHub URL").fill(folder);
  await page.getByRole("button", { name: "Add Repo", exact: true }).click();
  await expect(page.locator(".sources-status")).toHaveText(cli("package", "source", "add", folder).stderr.trim());
  await page.getByRole("button", { name: "Add Skills from GitHub" }).click();
  await page.getByLabel("GitHub URL").fill(pathToFileURL(extra).href);
  await expect(page.getByLabel("Source id")).toHaveValue("ui-extra");
  await page.getByLabel("Source id").fill("uiextra");
  await page.getByRole("button", { name: "Add Repo", exact: true }).click();
  await expect(page.getByRole("tab", { name: /Remote/ })).toHaveAttribute("aria-selected", "true");
  // Two packages leave a choice, so nothing installs on its own.
  await expect(page.locator(".sources-status")).toHaveText("Added uiextra: 2 packages.");
  expect(listed("uiextra")).toMatchObject({ installed: false });
  expect(cliJson("package", "source", "list").map((source) => source.id)).toContain("uiextra");
  // Skills that are off fold behind a row that counts them, closed by default.
  await expect(offSummary(page, "uiextra")).toContainText("2 skills not turned on");
  await expect(offList(page, "uiextra")).toBeHidden();
  // The card lists the repo's packages, and follows a refresh.
  await expect(sourceRow(page, "uiextra").locator(".item-label")).toHaveText(["UI Extra", "UI Extra Two"]);
  const extraSecond = commit(extra, {
    "packages/uiextra/rules.md": "## UI extra v2\n",
    "packages/uiextrathree/package.config.json": manifest("uiextrathree", "UI Extra Three"),
    "packages/uiextrathree/rules.md": "## UI extra three\n",
  });
  expect(cli("package", "source", "refresh", "uiextra").status).toBe(0);
  await page.reload();
  await expect(sourceRow(page, "uiextra").locator(".item-label")).toHaveCount(3);
  await expect(sourceRow(page, "uiextra")).toContainText("UI Extra Three");
  expect(cliJson("package", "source", "list").find((source) => source.id === "uiextra").revision).toBe(extraSecond);
  // The group switch: with two or more to install it shows them first, as Install All, then
  // installs and turns them all on; each is then its own install.
  await expect(groupSwitch(page, "uiextra")).not.toBeChecked();
  await groupSwitch(page, "uiextra").dispatchEvent("click");
  await expect(dialog(page).locator(".package-preview-entry")).toHaveCount(3);
  await expect(dialog(page)).toContainText("uiextra/uiextra");
  await expect(dialog(page)).toContainText("uiextra/uiextratwo");
  // Every package below is from an unverified source, so the warning says so once instead of
  // naming them all again.
  await expect(dialog(page)).toContainText("These packages come from an unverified source.");
  await expect(dialog(page)).not.toContainText("uiextra/uiextra, ");
  // A changed plan replaces the list and the button's count with it. The first confirm is answered
  // with a two-package plan; confirming that one is refused by the service with the real three.
  const full = (await (await page.request.get("/api/packages/install-all-preview?source=uiextra")).json()).result;
  let refusals = 0;
  await page.route("**/api/packages/install-all", (route) => {
    if (refusals++ > 0) return route.fallback();
    return route.fulfill({ status: 409, json: { ok: false, error: { code: "confirmationRequired", message: "what installing everything from uiextra would bring changed", details: { planChanged: true, preview: full.packages.slice(0, 2), plan: full.plan.slice(0, 2), warning: full.warning } } } });
  });
  const turnOns = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && /\/api\/config\/packages\/bulk$/.test(request.url())) turnOns.push(request.postDataJSON());
  });
  await dialog(page).getByRole("button", { name: "Install and Turn On 3", exact: true }).click();
  await expect(dialog(page).locator(".package-preview-entry")).toHaveCount(2);
  await dialog(page).getByRole("button", { name: "Install and Turn On 2", exact: true }).click();
  await expect(dialog(page).locator(".package-preview-entry")).toHaveCount(3);
  await dialog(page).getByRole("button", { name: "Install and Turn On 3", exact: true }).click();
  await expect(dialog(page)).toBeHidden();
  await page.unroute("**/api/packages/install-all");
  // The source switch turns its packages on in one step, from the plan that was accepted.
  expect(turnOns).toHaveLength(1);
  expect([...turnOns[0].ids].sort()).toEqual(["uiextra", "uiextrathree", "uiextratwo"]);
  for (const id of ["uiextra", "uiextratwo", "uiextrathree"]) expect(listed(id)).toMatchObject({ installed: true, active: true, revision: extraSecond });
  await expect(groupSwitch(page, "uiextra")).toBeChecked();
  // Off turns every package off and leaves them installed.
  await groupSwitch(page, "uiextra").dispatchEvent("click");
  await expect.poll(() => ["uiextra", "uiextratwo", "uiextrathree"].map((id) => listed(id).active)).toEqual([false, false, false]);
  expect(listed("uiextratwo")).toMatchObject({ installed: true });
  // Opened, the list shows the skills that are off. One turned on moves above the count, which
  // drops, and the list stays open.
  await expect(offSummary(page, "uiextra")).toContainText("3 skills not turned on");
  await offSummary(page, "uiextra").getByRole("button", { name: "Show" }).click();
  await expect(offList(page, "uiextra")).toBeVisible();
  await offList(page, "uiextra").getByRole("checkbox", { name: "UI Extra Two" }).dispatchEvent("click");
  await expect.poll(() => listed("uiextratwo").active).toBe(true);
  await expect(onRows(page, "uiextra").locator(".item-label")).toHaveText(["UI Extra Two"]);
  await expect(offSummary(page, "uiextra")).toContainText("2 skills not turned on");
  await expect(offList(page, "uiextra")).toBeVisible();
  await expect(offSummary(page, "uiextra").getByRole("button", { name: "Hide" })).toBeVisible();
  // Closed, turning it off counts it back and leaves the list closed.
  await offSummary(page, "uiextra").getByRole("button", { name: "Hide" }).click();
  await onRows(page, "uiextra").getByRole("checkbox", { name: "UI Extra Two" }).dispatchEvent("click");
  await expect.poll(() => listed("uiextratwo").active).toBe(false);
  await expect(offSummary(page, "uiextra")).toContainText("3 skills not turned on");
  await expect(onRows(page, "uiextra")).toHaveCount(0);
  await expect(offList(page, "uiextra")).toBeHidden();
  // With exactly one package left to install, the group switch installs it without Install All,
  // but an unverified repo still shows its install preview and warning first. Cancel installs
  // nothing and turns nothing on, so the group switch stays off; confirming installs it and turns
  // all three on.
  expect(cli("package", "remove", "uiextrathree").status).toBe(0);
  await page.reload();
  await groupSwitch(page, "uiextra").dispatchEvent("click");
  await expect(dialog(page).locator('[data-slot="warning"]')).toContainText("not in RoboRepo's trusted catalog");
  await dialog(page).getByRole("button", { name: "Cancel" }).click();
  await expect(dialog(page)).toBeHidden();
  await expect(groupSwitch(page, "uiextra")).not.toBeChecked();
  expect(listed("uiextrathree")).toMatchObject({ installed: false, active: false });
  expect(["uiextra", "uiextratwo"].map((id) => listed(id).active)).toEqual([false, false]);
  await groupSwitch(page, "uiextra").dispatchEvent("click");
  await dialog(page).getByRole("button", { name: "Install and Turn On", exact: true }).click();
  await expect(dialog(page)).toBeHidden();
  await expect.poll(() => ["uiextra", "uiextratwo", "uiextrathree"].map((id) => listed(id).active)).toEqual([true, true, true]);
  await expect(groupSwitch(page, "uiextra")).toBeChecked();
  // Remove takes the repo and its installed packages.
  await removeFromMenu(sourceRow(page, "uiextra"), "uiextra");
  await expect(dialog(page)).toContainText("are turned off and removed.");
  await dialog(page).getByRole("button", { name: "Remove", exact: true }).click();
  await expect(dialog(page)).toBeHidden();
  await expect(sourceRow(page, "uiextra")).toHaveCount(0);
  for (const id of ["uiextra", "uiextratwo", "uiextrathree"]) expect(listed(id)).toBeUndefined();

  // Portal: a one-package repo's Remove takes the repo. CLI: the folder source goes, its files stay.
  await removeFromMenu(sourceRow(page, "uiteam"), "uiteam");
  await dialog(page).getByRole("button", { name: "Remove", exact: true }).click();
  await expect(dialog(page)).toBeHidden();
  await expect(sourceRow(page, "uiteam")).toHaveCount(0);
  expect(cliJson("package", "source", "list").map((source) => source.id)).not.toContain("uiteam");
  await page.getByRole("tab", { name: /Local/ }).click();
  // A folder's menu is named by its path, like its title.
  await removeFromMenu(sourceRow(page, "uifolder"), await sourceRow(page, "uifolder").locator(".source-title h2").textContent());
  await expect(dialog(page)).toContainText("The folder's files stay.");
  await dialog(page).getByRole("button", { name: "Remove", exact: true }).click();
  await expect(dialog(page)).toBeHidden();
  await expect(sourceRow(page, "uifolder")).toHaveCount(0);
  expect(cliJson("package", "source", "list").map((source) => source.id).sort()).toEqual(["builtin", "local"]);
  expect(fs.existsSync(path.join(folder, "uifolderpkg", "package.config.json"))).toBe(true);
  for (const id of ["uiownpkg", "uiownpkg2"]) fs.rmSync(path.join(workspacePackages, id), { recursive: true, force: true });
});

// Each card state from the package view, seeded through the CLI: no longer offered, its source
// repointed, can't be found (with Remove), and hidden by a workspace override.
test("cards show each state the package view reports", async ({ page }) => {
  test.setTimeout(120_000);
  const repoFor = (name, files) => {
    const dir = path.join(tmp, name);
    fs.mkdirSync(dir, { recursive: true });
    fixtureGit(dir, "init", "-q");
    commit(dir, files);
    return dir;
  };
  const pkgFiles = (id, label) => ({ [`packages/${id}/package.config.json`]: manifest(id, label), [`packages/${id}/rules.md`]: `## ${label}\n` });
  const ok = (...args) => {
    const result = cli(...args);
    expect(result.status, `${args.join(" ")}\n${result.stderr}`).toBe(0);
  };

  // Setup runs inside the try, so a failure partway through still cleans up what it added.
  let workspacePackages = null;
  try {
    // No longer offered: installed, then the source's next commit drops it.
    const dropping = repoFor("st-drop", { ...pkgFiles("stdropped", "St Dropped"), ...pkgFiles("stkept", "St Kept") });
    ok("package", "source", "add", pathToFileURL(dropping).href, "--id", "stdrop");
    ok("package", "install", "stdrop/stdropped", "--yes");
    fs.rmSync(path.join(dropping, "packages", "stdropped"), { recursive: true });
    fixtureGit(dropping, "add", "-A");
    fixtureGit(dropping, "commit", "-q", "-m", "drop");
    ok("package", "source", "refresh", "stdrop");

    // Source repointed: installed from one repo, then the source record names another that offers the
    // same package.
    const first = repoFor("st-first", pkgFiles("stmoved", "St Moved"));
    const second = repoFor("st-second", pkgFiles("stmoved", "St Moved"));
    ok("package", "source", "add", pathToFileURL(first).href, "--id", "stmove");
    ok("package", "install", "stmove/stmoved", "--yes");
    const sourcesFile = path.join(cliEnv.ROBOREPO_STATE_ROOT, "package-sources.json");
    const config = JSON.parse(fs.readFileSync(sourcesFile, "utf8"));
    config.sources = config.sources.map((source) => (source.id === "stmove" ? { ...source, url: pathToFileURL(second).href } : source));
    fs.writeFileSync(sourcesFile, JSON.stringify(config, null, 2));
    ok("package", "source", "refresh", "stmove");

    // Can't be found: a folder package installed, then its folder deleted.
    const folder = path.join(tmp, "st-folder");
    fs.mkdirSync(path.join(folder, "stgone"), { recursive: true });
    fs.writeFileSync(path.join(folder, "stgone", "package.config.json"), manifest("stgone", "St Gone"));
    fs.writeFileSync(path.join(folder, "stgone", "rules.md"), "## St gone\n");
    addFolderSource(folderSourceEnv, "stfolder", folder);
    ok("package", "install", "stfolder/stgone", "--yes");
    fs.rmSync(path.join(folder, "stgone"), { recursive: true });

    // Hidden: a workspace package with the same id as an installed GitHub copy. The install record
    // keeps the GitHub copy in use, so the workspace one is shadowed.
    const shadowRepo = repoFor("st-shadow", pkgFiles("stshadow", "St Shadow"));
    ok("package", "source", "add", pathToFileURL(shadowRepo).href, "--id", "stshade");
    ok("package", "install", "stshade/stshadow", "--yes");
    workspacePackages = cliJson("package", "source", "info", "local").location;
    fs.mkdirSync(path.join(workspacePackages, "stshadow"), { recursive: true });
    fs.writeFileSync(path.join(workspacePackages, "stshadow", "package.config.json"), manifest("stshadow", "St Shadow Local"));
    fs.writeFileSync(path.join(workspacePackages, "stshadow", "rules.md"), "## St shadow local\n");

    // Collision: two folder sources offer one id and nothing chose between them.
    for (const [dir, id] of [["st-clash-a", "stclasha"], ["st-clash-b", "stclashb"]]) {
      const root = path.join(tmp, dir);
      fs.mkdirSync(path.join(root, "stclash"), { recursive: true });
      fs.writeFileSync(path.join(root, "stclash", "package.config.json"), manifest("stclash", "St Clash"));
      fs.writeFileSync(path.join(root, "stclash", "rules.md"), "## St clash\n");
      addFolderSource(folderSourceEnv, id, root);
    }

    await page.goto("/agents");
    // The clash stops the config snapshot from loading; the page says why and keeps the tabs.
    await expect(page.getByRole("alert").filter({ hasText: "Agent config could not be read:" })).toContainText("stclash");
    // Installed packages have no categories or switches without the snapshot, so a tab holds them
    // back and says so, rather than listing them as available.
    await page.getByRole("tab", { name: /Remote/ }).click();
    await expect(page.locator(".package-tab-panel")).toContainText("Installed packages show again once the agent config can be read.");
    await expect(card(page, "St Dropped")).toHaveCount(0);
    await expect(card(page, "St Kept").getByRole("checkbox", { name: "St Kept" })).not.toBeChecked();
    await page.getByRole("tab", { name: /Local/ }).click();
    const clashA = card(page, "stclasha/stclash");
    await expect(clashA.locator(".package-state-note")).toHaveText("Shares its id with stclashb/stclash; install the one you want");
    await expect(card(page, "stclashb/stclash")).toBeVisible();
    // A preview that returns after Cancel does not reopen the dialog.
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    await page.route("**/api/packages/install-preview**", async (route) => {
      await held;
      await route.continue();
    });
    const previewResponse = page.waitForResponse("**/api/packages/install-preview**");
    await clashA.getByRole("button", { name: "Install stclasha/stclash" }).click();
    await expect(dialog(page)).toContainText("Reading what it would install");
    await dialog(page).getByRole("button", { name: "Cancel" }).click();
    await expect(dialog(page)).toBeHidden();
    release();
    // The late answer has arrived in full, and the page has had a turn to act on it.
    await (await previewResponse).finished();
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));
    await expect(dialog(page)).toBeHidden();
    await page.unroute("**/api/packages/install-preview**");
    await clashA.getByRole("button", { name: "Install stclasha/stclash" }).click();
    await dialog(page).getByRole("button", { name: "Install and Turn On", exact: true }).click();
    await expect(dialog(page)).toBeHidden();
    await expect(clashA).toHaveCount(0);
    await expect(page.getByText("Agent config could not be read:")).toHaveCount(0);
    expect(listed("stclash")).toMatchObject({ sourceId: "stclasha", installed: true });

    await page.getByRole("tab", { name: /Remote/ }).click();
    await expect(card(page, "St Dropped").locator(".package-state-note")).toHaveText("No longer offered by its source");
    await expect(card(page, "St Moved").locator(".package-state-note")).toHaveText("Its source now points at a different repo");
    await expect(card(page, "St Moved").getByRole("button", { name: "Update St Moved" })).toHaveCount(0);


    await page.getByRole("tab", { name: /Local/ }).click();
    await expect(card(page, "local/stshadow").locator(".package-state-note")).toHaveText("Name conflict: this Local package has the same name as a Remote package. RoboRepo is using stshade/stshadow and ignoring this one. To switch, turn that one off, then run: roborepo package install local/stshadow");
    const gone = card(page, "stfolder/stgone");
    await expect(gone.locator(".package-state-note")).toContainText("Can't be found: ");
    await gone.getByRole("button", { name: "Remove stfolder/stgone" }).click();
    // Its source is a folder, so the dialog says its files stay.
    await expect(dialog(page)).toContainText("Its folder is left as it is");
    await dialog(page).getByRole("button", { name: "Remove", exact: true }).click();
    await expect(dialog(page)).toBeHidden();
    await expect(gone).toHaveCount(0);
    expect(cliJson("package", "list").unresolved.some((entry) => entry.id === "stgone")).toBe(false);
  } finally {
    // Leave the shared hermetic machine as it was for later specs.
    if (workspacePackages) fs.rmSync(path.join(workspacePackages, "stshadow"), { recursive: true, force: true });
    removeOwned({
      packages: ["stdropped", "stmoved", "stshadow", "stgone", "stclash"],
      sources: ["stdrop", "stmove", "stfolder", "stshade", "stclasha", "stclashb"],
    });
  }
});

// Skills added with `roborepo add skill` land on Local. One that applied cleanly has no status
// badge; one whose skill copy went missing reads Partly installed; one a harness's own skill of
// the same name shadows reads Blocked, and its badge's hover text gives that reason. `add` refuses a
// name a harness already uses, so the harness's own skill is made after the add.
test("Local cards say when an added skill is only partly installed or blocked", async ({ page }) => {
  const home = cliEnv.HOME;
  const workspacePackages = cliJson("package", "source", "info", "local").location;
  const ids = ["ui-added-ok", "ui-added-partial", "ui-added-blocked"];
  const nativeSkill = path.join(home, ".claude", "skills", "ui-added-blocked");
  try {
    for (const id of ids) {
      const folder = path.join(tmp, "added", id);
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, "SKILL.md"), `---\nname: ${id}\ndescription: ${id} fixture.\n---\n\n# ${id}\n`);
      const added = cli("add", "skill", folder);
      expect(added.status, added.stderr).toBe(0);
    }
    fs.rmSync(nativeSkill, { force: true });
    fs.mkdirSync(nativeSkill, { recursive: true });
    fs.writeFileSync(path.join(nativeSkill, "SKILL.md"), "---\nname: ui-added-blocked\ndescription: The user's own.\n---\n");
    fs.rmSync(path.join(cliEnv.ROBOREPO_STATE_ROOT, "skills", "ui-added-partial"), { recursive: true, force: true });

    await page.goto("/agents");
    await page.getByRole("tab", { name: /Local/ }).click();
    const statusBadge = (label) => card(page, label).locator(".badge").filter({ hasText: /^(Partly installed|Blocked)$/ });
    await expect(card(page, "Ui Added Ok")).toBeVisible();
    await expect(statusBadge("Ui Added Ok")).toHaveCount(0);
    await expect(statusBadge("Ui Added Partial")).toHaveText("Partly installed");
    await expect(statusBadge("Ui Added Partial")).toHaveAttribute("title", /skill cache missing/);
    await expect(statusBadge("Ui Added Blocked")).toHaveText("Blocked");
    await expect(statusBadge("Ui Added Blocked")).toHaveAttribute("title", /^Not loaded in any harness\. Claude Code uses its own skill named ui-added-blocked/);
  } finally {
    removeOwned({ packages: ids });
    fs.rmSync(nativeSkill, { recursive: true, force: true });
    for (const id of ids) fs.rmSync(path.join(workspacePackages, id), { recursive: true, force: true });
  }
});

test("adding a repo with one package installs it and turns it on", async ({ page }) => {
  const repo = path.join(tmp, "ui-single");
  fs.mkdirSync(repo, { recursive: true });
  fixtureGit(repo, "init", "-q");
  commit(repo, { "packages/uisingle/package.config.json": manifest("uisingle", "UI Single"), "packages/uisingle/rules.md": "## UI single\n" });
  try {
    await page.goto("/agents");
    await page.getByRole("tab", { name: /Remote/ }).click();
    await page.getByRole("button", { name: "Add Skills from GitHub" }).click();
    await page.getByLabel("GitHub URL").fill(pathToFileURL(repo).href);
    await page.getByLabel("Source id").fill("uisingle");
    await page.getByRole("button", { name: "Add Repo", exact: true }).click();
    // Nothing to choose between, so adding it is the choice to use it. Being outside the trusted
    // catalog, it shows the install preview's warning first. Cancel keeps the repo added and
    // installs nothing.
    await expect(dialog(page).locator('[data-slot="warning"]')).toContainText("not in RoboRepo's trusted catalog");
    await dialog(page).getByRole("button", { name: "Cancel" }).click();
    await expect(page.locator(".sources-status")).toContainText("Nothing installed.");
    expect(listed("uisingle")).toMatchObject({ installed: false, active: false });
    await expect(card(page, "UI Single").getByRole("checkbox", { name: "UI Single" })).not.toBeChecked();
    // Added again, confirming installs it and turns it on.
    expect(cli("package", "source", "remove", "uisingle").status).toBe(0);
    await page.reload();
    await page.getByRole("tab", { name: /Remote/ }).click();
    await page.getByRole("button", { name: "Add Skills from GitHub" }).click();
    await page.getByLabel("GitHub URL").fill(pathToFileURL(repo).href);
    await page.getByLabel("Source id").fill("uisingle");
    await page.getByRole("button", { name: "Add Repo", exact: true }).click();
    await dialog(page).getByRole("button", { name: "Install and Turn On", exact: true }).click();
    await expect(page.locator(".sources-status")).toHaveText("Added UI Single and turned it on.");
    await expect(dialog(page)).toBeHidden();
    expect(listed("uisingle")).toMatchObject({ installed: true, active: true });
    await expect(card(page, "UI Single").getByRole("checkbox", { name: "UI Single" })).toBeChecked();
  } finally {
    removeOwned({ packages: ["uisingle"], sources: ["uisingle"] });
  }
});

// Remote's Suggested Skills section lists each suggested repo not added yet. Add runs the add dialog's add:
// a one-package repo installs after its confirmation and turns on, and leaves the section. A failed
// add keeps the suggestion and shows the error. The list is routed to fixtures, so nothing reaches
// the network.
test("a suggested repo is added, installed, and turned on in one step", async ({ page }) => {
  const repo = path.join(tmp, "ui-suggested");
  fs.mkdirSync(repo, { recursive: true });
  fixtureGit(repo, "init", "-q");
  commit(repo, { "packages/uisuggested/package.config.json": manifest("uisuggested", "UI Suggested"), "packages/uisuggested/rules.md": "## UI suggested\n" });
  const repoUrl = pathToFileURL(repo).href;
  const missing = "https://github.com/example/missing-suggestion";
  const fixtures = [
    { repo: repoUrl, url: repoUrl, display: repo, description: "A suggested fixture repo." },
    { repo: missing, url: `${missing}.git`, display: "example/missing-suggestion", description: "A suggestion whose add fails." },
  ];
  // Each suggestion is added when a source has its URL, as the service reports it.
  await page.route("**/api/packages/suggested", (route) => {
    const urls = new Set(cliJson("package", "source", "list").map((source) => source.location));
    route.fulfill({ json: { ok: true, result: fixtures.map((entry) => ({ ...entry, addedAs: urls.has(entry.url) ? "added" : null })) } });
  });
  await page.route("**/api/packages/sources", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const { location } = route.request().postDataJSON();
    if (location === missing) return route.fulfill({ status: 503, json: { ok: false, error: { code: "unavailable", message: "repo not reachable (test)", details: null } } });
    // Held briefly, so the pending row can be seen.
    await new Promise((resolve) => setTimeout(resolve, 400));
    return route.fallback();
  });
  try {
    await page.goto("/agents");
    await page.getByRole("tab", { name: /Remote/ }).click();
    const suggested = page.getByRole("region", { name: "Suggested Skills" });
    await expect(suggested.getByText("A suggested fixture repo.")).toBeVisible();
    await expect(suggested.getByText("A suggestion whose add fails.")).toBeVisible();

    await suggested.getByRole("button", { name: "Add example/missing-suggestion" }).click();
    await expect(page.locator(".sources-status")).toHaveText("repo not reachable (test)");
    await expect(suggested.getByRole("button", { name: "Add example/missing-suggestion" })).toBeEnabled();

    await suggested.getByRole("button", { name: `Add ${repo}` }).click();
    await expect(page.locator(".source-pending")).toContainText(`Adding ${repoUrl}`);
    await expect(suggested.getByRole("button", { name: `Add ${repo}` })).toBeDisabled();
    await dialog(page).getByRole("button", { name: "Install and Turn On", exact: true }).click();
    await expect(page.locator(".sources-status")).toHaveText("Added UI Suggested and turned it on.");
    expect(listed("uisuggested")).toMatchObject({ installed: true, active: true });
    await expect(card(page, "UI Suggested").getByRole("checkbox", { name: "UI Suggested" })).toBeChecked();
    await expect(suggested.getByText("A suggested fixture repo.")).toHaveCount(0);
    await expect(suggested.getByText("A suggestion whose add fails.")).toBeVisible();
  } finally {
    removeOwned({ packages: ["uisuggested"], sources: ["ui-suggested"] });
  }
});

test("a suggested list that cannot be read shows its error, leaves the Remote tab working, and recovers", async ({ page }) => {
  let readable = false;
  const suggestion = { repo: "https://github.com/example/recovered", url: "https://github.com/example/recovered.git", display: "example/recovered", description: "Listed once the read works.", addedAs: null };
  await page.route("**/api/packages/suggested", (route) => (readable
    ? route.fulfill({ json: { ok: true, result: [suggestion] } })
    : route.fulfill({ status: 500, json: { ok: false, error: { code: "invalid", message: "suggested list unreadable (test)", details: null } } })));
  await page.goto("/agents");
  await page.getByRole("tab", { name: /Remote/ }).click();
  const suggested = page.getByRole("region", { name: "Suggested Skills" });
  await expect(suggested).toContainText("Suggested skills could not be read: suggested list unreadable (test)");
  await expect(page.getByRole("button", { name: "Add Skills from GitHub" })).toBeEnabled();
  // Nothing else on the page changes, so the page's own 10 s poll must redraw for this alone.
  readable = true;
  await expect(suggested.getByRole("button", { name: "Add example/recovered" })).toBeVisible({ timeout: 20_000 });
  await expect(suggested).not.toContainText("could not be read");
});

// A package's manifest is written by whoever published it. Its link reaches the page only as an
// http or https address: a `javascript:` entry never becomes an anchor.
test("a package link with a script scheme is never rendered as an anchor", async ({ page }) => {
  const repo = path.join(tmp, "ui-links");
  fs.mkdirSync(repo, { recursive: true });
  fixtureGit(repo, "init", "-q");
  const withUrls = (id, label, urls) => JSON.stringify({ ...JSON.parse(manifest(id, label)), urls });
  commit(repo, {
    "packages/uiscriptlink/package.config.json": withUrls("uiscriptlink", "UI Script Link", [{ label: "Docs", url: "javascript:document.title='ran'" }]),
    "packages/uiscriptlink/rules.md": "## UI script link\n",
    "packages/uiweblink/package.config.json": withUrls("uiweblink", "UI Web Link", [{ label: "Script", url: "javascript:document.title='ran'" }, { label: "Docs", url: "https://example.com/docs" }]),
    "packages/uiweblink/rules.md": "## UI web link\n",
  });
  try {
    expect(cli("package", "source", "add", pathToFileURL(repo).href, "--id", "uilinks").status).toBe(0);
    for (const id of ["uiscriptlink", "uiweblink"]) {
      expect(cli("package", "install", `uilinks/${id}`, "--yes").status).toBe(0);
      // Rows of packages that are on are listed; the rest sit in a folded list.
      expect(cli("package", "enable", id).status).toBe(0);
    }
    await page.goto("/agents");
    await page.getByRole("tab", { name: /Remote/ }).click();
    await expect(card(page, "UI Web Link")).toBeVisible();
    await expect(card(page, "UI Web Link").locator('[data-slot="link-icon"]')).toHaveAttribute("href", "https://example.com/docs");
    await expect(card(page, "UI Script Link").locator('[data-slot="link-icon"]')).toBeHidden();
    const hrefs = await page.locator("a[href]").evaluateAll((anchors) => anchors.map((anchor) => anchor.getAttribute("href")));
    expect(hrefs.filter((href) => /^\s*(javascript|data|vbscript|file):/i.test(href))).toEqual([]);
  } finally {
    removeOwned({ packages: ["uiscriptlink", "uiweblink"], sources: ["uilinks"] });
  }
});

// The add dialog shows the id a URL would get. Sent before the lookup for a new URL answers, the add
// leaves the id to the service rather than sending the one derived for the URL typed before.
test("an add sent before the id lookup answers lets the service derive the id", async ({ page }) => {
  const sent = [];
  await page.route(/\/api\/packages\/source-id\?location=.*second/, () => {});
  await page.route("**/api/packages/sources", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    sent.push(route.request().postDataJSON());
    return route.fulfill({ status: 400, json: { ok: false, error: { code: "usage", message: "stopped by the test", details: null } } });
  });
  await page.goto("/agents");
  await page.getByRole("tab", { name: /Remote/ }).click();
  await page.getByRole("button", { name: "Add Skills from GitHub" }).click();
  await page.getByLabel("GitHub URL").fill("https://github.com/example/first");
  await expect(page.getByLabel("Source id")).not.toHaveValue("");
  await page.getByLabel("GitHub URL").fill("https://github.com/example/second");
  await expect(page.getByLabel("Source id")).toHaveValue("");
  await page.getByRole("button", { name: "Add Repo", exact: true }).click();
  await expect(page.locator(".sources-status")).toHaveText("stopped by the test");
  expect(sent).toEqual([{ location: "https://github.com/example/second" }]);
});

test("a refused source action shows the package service's message", async ({ page }) => {
  await page.goto("/agents");
  await page.getByRole("tab", { name: /Remote/ }).click();
  await page.getByRole("button", { name: "Add Skills from GitHub" }).click();
  await page.getByLabel("GitHub URL").fill("not a repo or folder");
  await page.getByRole("button", { name: "Add Repo", exact: true }).click();
  const expected = cli("package", "source", "add", "not a repo or folder").stderr.trim();
  expect(expected).not.toBe("");
  await expect(page.locator(".sources-status")).toHaveText(expected);
});

// An unused Local tab walks through three steps (choose where your skills live, add /skill-write,
// write one), each checked once done. The steps stand in for the empty Workspace
// card, so the first one, once done, says where the folder is and offers to change it. Local has no
// Add a Folder: a folder of skills you have is chosen in the first step.
test("Local's setup walks through three steps until the workspace holds a skill", async ({ page }) => {
  let chosen = false;
  let writeOn = false;
  await page.route("**/api/workspace", async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    await route.fulfill({ response, json: chosen ? { ...json, origin: "chosen", display: "~/Dropbox/roborepo-workspace" } : json });
  });
  await page.route("**/api/packages", async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    const packages = json.result.packages.map((row) => (row.id === "skill-write" ? { ...row, active: writeOn } : row));
    await route.fulfill({ response, json: { ...json, result: { ...json.result, packages } } });
  });
  const local = async () => {
    await page.goto("/agents");
    await page.getByRole("tab", { name: /Local/ }).click();
  };
  const steps = page.locator(".sources-onboarding > ol > li");

  await local();
  await expect(page.getByText("Create your own skills")).toBeVisible();
  await expect(steps).toHaveCount(3);
  await expect(steps.nth(1).locator(".sources-step-title")).toHaveText("Add /skill-write to your harness");
  await expect(page.getByRole("button", { name: "Choose a Folder" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Add /skill-write" })).toBeVisible();
  await expect(page.locator(".sources-onboarding")).toContainText("Already have a folder of skills?");
  // The default workspace is never offered as a choice: the step asks for a folder.
  await expect(page.getByRole("button", { name: "Keep them on this computer" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Add a Folder" })).toHaveCount(0);
  await expect(sourceRow(page, "local")).toHaveCount(0);

  chosen = true;
  await local();
  await expect(steps.nth(0)).toHaveClass(/is-done/);
  await expect(steps.nth(0).locator('[data-slot="folder-location"]')).toHaveText("~/Dropbox/roborepo-workspace");
  await expect(steps.nth(0).getByRole("button", { name: "Change" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Choose a Folder" })).toHaveCount(0);
  await expect(steps.nth(1)).not.toHaveClass(/is-done/);

  writeOn = true;
  await local();
  await expect(steps.nth(1)).toHaveClass(/is-done/);
  await expect(page.getByRole("button", { name: "Add /skill-write" })).toHaveCount(0);
  await expect(steps.nth(2)).not.toHaveClass(/is-done/);
  await expect(sourceRow(page, "local")).toHaveCount(0);
});

test("package tabs and sources stay out of a single-repo scope", async ({ page }) => {
  await page.goto("/agents");
  await expect(page.getByRole("tablist", { name: "Package tabs" })).toBeVisible();
  await page.goto("/agents?repo=roborepo");
  // The scoped view rendered (the seeded repo has no readable checkout), so an absent tab list
  // means the scope left it out, not that nothing drew.
  await expect(page.getByText("Primary checkout unavailable")).toBeVisible();
  await expect(page.getByRole("tablist", { name: "Package tabs" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Add (a Folder|Skills from GitHub)$/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Install / })).toHaveCount(0);

  // Back to All repos through the selector: the tabs and sources return without waiting for a poll.
  await page.getByRole("button", { name: /^Repo: / }).click();
  await page.getByRole("option", { name: "All repos", exact: true }).click();
  await expect(page.getByRole("tablist", { name: "Package tabs" })).toBeVisible({ timeout: 3_000 });
  await page.getByRole("tab", { name: /Local/ }).click();
  await expect(page.getByText("Create your own skills")).toBeVisible();
});

// The uninstall lives on Settings, not Agents. Its routes are stubbed: the first click only lists
// what would go, Cancel leaves everything, and Uninstall is what posts the confirm.
test("uninstall is a Settings action that lists what goes before it runs", async ({ page }) => {
  const posts = [];
  await page.route("**/api/maintenance/uninstall/preview", (route) => route.fulfill({ json: { workspace: "/ws", removals: ["remove: /home/.claude/settings.json"] } }));
  await page.route("**/api/maintenance/uninstall", (route) => {
    posts.push(route.request().postDataJSON());
    return route.fulfill({ json: { workspace: "/ws", npmCommand: "npm uninstall -g roborepo" } });
  });
  await page.goto("/agents");
  await expect(page.getByRole("tablist", { name: "Package tabs" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Uninstall/ })).toHaveCount(0);

  await page.goto("/settings");
  const start = page.getByRole("button", { name: "Uninstall…" });
  await expect(start).toHaveAttribute("data-btn", "danger");
  await start.click();
  await expect(page.locator(".uninstall-removals li")).toHaveText(["remove: /home/.claude/settings.json"]);
  await expect(page.getByText("Kept: your workspace at /ws")).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.locator(".uninstall-removals")).toHaveCount(0);
  expect(posts).toHaveLength(0);

  await start.click();
  await page.getByRole("button", { name: "Uninstall", exact: true }).click();
  await expect(page.getByText("RoboRepo is uninstalled. Your workspace was kept.")).toBeVisible();
  await expect(page.locator(".uninstall-done code")).toHaveText("npm uninstall -g roborepo");
  expect(posts).toEqual([{ confirm: true }]);
});

// A dry run that failed is not "nothing to remove", and a failed uninstall says what it had already
// done. Cancel is off while it runs, so its result can't be hidden.
test("a failed uninstall says why and what it had already removed", async ({ page }) => {
  let preview = { ok: false, removals: [], stderr: "dry run broke" };
  await page.route("**/api/maintenance/uninstall/preview", (route) => route.fulfill({ json: preview }));
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await page.route("**/api/maintenance/uninstall", async (route) => {
    await held;
    return route.fulfill({ status: 500, json: { ok: false, output: ["remove: /home/.claude/settings.json"], npmCommand: "npm uninstall -g roborepo", npmRemoved: false, stderr: "rm failed" } });
  });
  await page.goto("/settings");
  const start = page.getByRole("button", { name: "Uninstall…" });
  await start.click();
  await expect(page.locator(".uninstall-error")).toHaveText("dry run broke");
  await expect(page.getByRole("button", { name: "Uninstall", exact: true })).toHaveCount(0);

  preview = { ok: true, workspace: "/ws", removals: ["remove: /home/.claude/settings.json"] };
  await start.click();
  await page.getByRole("button", { name: "Uninstall", exact: true }).click();
  await expect(page.getByRole("button", { name: "Cancel" })).toBeDisabled();
  release();
  const error = page.locator(".uninstall-confirm .uninstall-error");
  await expect(error).toContainText("Uninstall did not finish: rm failed");
  await expect(error).toContainText("Done before it stopped:\nremove: /home/.claude/settings.json");
  await expect(error).toContainText("The app itself is still installed; to remove it, run npm uninstall -g roborepo");
  await expect(page.getByRole("button", { name: "Cancel" })).toBeEnabled();
});

// Moving the workspace from its card's menu: the dialog says where it will land (its own folder
// inside one that holds other things), the move copies it there, and the tab says where skills now
// go; the old workspace held none of the user's files, so nothing is said about keeping it. The workspace is moved back and the choice forgotten afterwards, so the
// other tests keep a never-chosen workspace.
test("the first step moves the workspace to a chosen folder", async ({ page }) => {
  const picked = path.join(cliEnv.HOME, "ui-synced");
  fs.mkdirSync(path.join(picked, "Photos"), { recursive: true });
  const skills = path.join(cliEnv.HOME, "ui-skills");
  fs.mkdirSync(path.join(skills, "uiskillpkg"), { recursive: true });
  fs.writeFileSync(path.join(skills, "uiskillpkg", "package.config.json"), manifest("uiskillpkg", "UI Skill Pkg"));
  const original = cliJson("package", "source", "list").find((source) => source.id === "local").location.replace(/[\\/]packages$/, "");
  try {
    await page.goto("/agents");
    await page.getByRole("tab", { name: /Local/ }).click();
    await page.getByRole("button", { name: "Choose a Folder" }).click();
    const dialog = page.locator("#workspace-move-modal");
    // A folder of skills would be used in place, its skills where they are.
    await pickFolder(dialog.locator("folder-picker"), skills);
    await expect(dialog.locator("#workspace-move-preview")).toHaveText("RoboRepo will use the skill in ~/ui-skills where it is, and keep new ones there.");
    await pickFolder(dialog.locator("folder-picker"), picked);
    await expect(dialog.locator("#workspace-move-preview")).toHaveText("Your skills will be kept in ~/ui-synced/roborepo-workspace.");
    await dialog.getByRole("button", { name: "Keep Skills Here" }).click();
    await expect(page.locator(".sources-status")).toHaveText("Your skills now go in ~/ui-synced/roborepo-workspace.");
    // The first step names the chosen folder as a person reads it; the full path is on hover.
    const location = page.locator('.sources-onboarding [data-slot="folder-location"]');
    await expect(location).toHaveText("~/ui-synced/roborepo-workspace");
    await expect(location).toHaveAttribute("title", path.join(picked, "roborepo-workspace"));
    expect(cli("workspace", "status").stdout).toContain("location: chosen");
    expect(fs.existsSync(path.join(picked, "Photos"))).toBe(true);
  } finally {
    const token = await portalToken(page);
    await page.request.post("/api/workspace/move", { data: { path: original }, headers: { "X-Cli-Portal-Token": token } });
    fs.rmSync(path.join(cliEnv.ROBOREPO_STATE_ROOT, "workspace-root.json"), { force: true });
    fs.rmSync(picked, { recursive: true, force: true });
    fs.rmSync(skills, { recursive: true, force: true });
  }
});
