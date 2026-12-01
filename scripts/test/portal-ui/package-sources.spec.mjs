// Package sources and installs on the Agents page, against the real hermetic server, alternating
// with `roborepo package ...` on the same state root: each step one surface takes shows in the
// other. One lifecycle: add a folder source (portal) and a GitHub source (CLI, a file:// fixture),
// an install refused because its plan changed after the preview, a confirmed install, enable, a new
// upstream commit, refresh, update, remove, and removing both sources.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test, expect } from "@playwright/test";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const cliEnv = JSON.parse(process.env.PORTAL_UI_CLI_ENV || "null");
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
// A source's own actions sit in its card's Actions menu.
async function sourceAction(page, id, action) {
  await sourceRow(page, id).getByRole("button", { name: `${id} actions` }).click();
  await page.locator(".menu-button-panel").getByRole("button", { name: action, exact: true }).click();
}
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

  // Portal: add the folder source. The CLI lists it.
  // System is the built-in library itself, so it lists no sources. A Local tab not used yet leads
  // with asking an agent to save a skill, and still lists the empty Workspace that skill goes to,
  // with the one Add a Folder in the note.
  await page.goto("/agents");
  await expect(page.getByRole("tablist", { name: "Package tabs" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Sources" })).toHaveCount(0);
  await page.getByRole("tab", { name: /Local/ }).click();
  await expect(page.getByText("No local packages yet")).toBeVisible();
  await expect(page.locator(".sources-onboarding")).toContainText("save this as a skill");
  await expect(sourceRow(page, "local")).toContainText("Workspace");
  await expect(page.getByRole("button", { name: "Add a Folder" })).toHaveCount(1);
  await page.getByRole("button", { name: "Add a Folder" }).click();
  // The id field waits for a location, then shows the id the add would give it.
  await expect(page.getByLabel("Source id")).toBeHidden();
  await page.getByLabel("Folder path").fill(folder);
  await expect(page.getByLabel("Source id")).toHaveValue("ui-folder");
  await page.getByLabel("Source id").fill("uifolder");
  await page.getByRole("button", { name: "Add Folder", exact: true }).click();
  await expect(sourceRow(page, "uifolder")).toBeVisible();
  await expect(page.locator(".sources-status")).toContainText("Added uifolder: 1 package.");
  // The folder is in neither Git nor a synced folder, so the row says so and offers the how-to.
  await expect(sourceRow(page, "uifolder").locator(".source-backup")).toContainText("Only on this computer");
  await expect(sourceRow(page, "uifolder").getByText("How to back it up")).toBeVisible();
  expect(cliJson("package", "source", "list").map((source) => source.id)).toContain("uifolder");

  // CLI: add the GitHub source. The portal shows it after a reload, with its package on Remote.
  expect(cli("package", "source", "add", pathToFileURL(repo).href, "--id", "uiteam").status).toBe(0);
  await page.reload();
  await expect(sourceRow(page, "uiteam")).toHaveCount(0);
  await page.getByRole("tab", { name: /Remote/ }).click();
  await expect(sourceRow(page, "uiteam")).toBeVisible();
  await expect(sourceRow(page, "uifolder")).toHaveCount(0);
  // A repo with one package: its package is the card's one row, and its Install the only one.
  await expect(sourceRow(page, "uiteam").getByRole("button", { name: "Install all from uiteam" })).toHaveCount(0);
  await expect(sourceRow(page, "uiteam").locator(".item")).toHaveCount(1);
  const tool = card(page, "UI Tool");
  await expect(sourceRow(page, "uiteam")).toContainText("UI Tool");
  // Not installed yet, it has its switch, off, and no Install button: switching it on installs it.
  await expect(tool.getByRole("checkbox", { name: "UI Tool" })).not.toBeChecked();
  await expect(tool.getByRole("button", { name: "Install UI Tool" })).toHaveCount(0);

  // Portal: the install preview names the first commit. The source moves (CLI) before confirming,
  // so the install is refused and the dialog shows the new commit; confirming again installs it.
  // The switch's input is visually hidden behind its track, as on every Agents row.
  await tool.getByRole("checkbox", { name: "UI Tool" }).dispatchEvent("click");
  await expect(dialog(page)).toContainText(`commit ${first.slice(0, 12)}`);
  await expect(dialog(page)).toContainText("This repository is not in RoboRepo's trusted catalog.");
  const second = commit(repo, { "packages/uitool/rules.md": "## UI tool v2\n" });
  expect(cli("package", "source", "refresh", "uiteam").status).toBe(0);
  await dialog(page).getByRole("button", { name: "Install and Turn On", exact: true }).click();
  await expect(dialog(page)).toContainText("changed since it was shown");
  await expect(dialog(page)).toContainText(`commit ${second.slice(0, 12)}`);
  await dialog(page).getByRole("button", { name: "Install and Turn On", exact: true }).click();
  await expect(dialog(page)).toBeHidden();
  // Installing turns it on: the CLI sees it active, and the row now has its switch. The hermetic
  // machine has no harness installed, so nothing reaches harness files here;
  // portal-package-routes-check.mjs asserts the re-apply.
  expect(listed("uitool")).toMatchObject({ installed: true, active: true, revision: second });
  await expect(tool.getByRole("checkbox", { name: "UI Tool" })).toBeChecked();
  // The card shows the commit; a row repeats it only when its pin differs.
  await expect(sourceRow(page, "uiteam").locator(".source-revision")).toHaveText(`at ${second.slice(0, 12)}`);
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

  // Portal: remove it. The CLI sees it gone; the source still offers it, so the card offers Install.
  await tool.getByRole("button", { name: "Remove UI Tool" }).click();
  await expect(dialog(page)).toContainText("Its installed copy is then deleted.");
  await dialog(page).getByRole("button", { name: "Remove", exact: true }).click();
  await expect(dialog(page)).toBeHidden();
  await expect(tool.getByRole("checkbox", { name: "UI Tool" })).not.toBeChecked();
  expect(listed("uitool")).toMatchObject({ installed: false, active: false });

  // The folder's package is on Local with its switch: a folder package is used in place, so its
  // switch installs it, as `roborepo package enable` does, and it has no Install.
  await page.getByRole("tab", { name: /Local/ }).click();
  const folderCard = card(page, "UI Folder Pkg");
  await expect(folderCard.getByRole("checkbox", { name: "UI Folder Pkg" })).toHaveCount(1);
  await expect(folderCard.getByRole("button", { name: "Install UI Folder Pkg" })).toHaveCount(0);

  // Portal: turn the folder package on, then remove it from its card. It is turned off first and
  // its folder stays.
  await folderCard.getByRole("checkbox", { name: "UI Folder Pkg" }).dispatchEvent("click");
  await expect.poll(() => listed("uifolderpkg")?.active).toBe(true);
  await folderCard.getByRole("button", { name: "Remove UI Folder Pkg" }).click();
  await expect(dialog(page)).toContainText("Its folder is left as it is");
  await dialog(page).getByRole("button", { name: "Remove", exact: true }).click();
  await expect(dialog(page)).toBeHidden();
  expect(listed("uifolderpkg")).toMatchObject({ installed: false, active: false });
  expect(fs.existsSync(path.join(folder, "uifolderpkg", "package.config.json"))).toBe(true);

  // Portal: add a second GitHub source, refresh it after a new commit, and remove it keeping the
  // package the CLI installed from it.
  const extra = path.join(tmp, "ui-extra");
  fs.mkdirSync(extra, { recursive: true });
  fixtureGit(extra, "init", "-q");
  commit(extra, {
    "packages/uiextra/package.config.json": manifest("uiextra", "UI Extra"),
    "packages/uiextra/rules.md": "## UI extra v1\n",
    "packages/uiextratwo/package.config.json": manifest("uiextratwo", "UI Extra Two"),
    "packages/uiextratwo/rules.md": "## UI extra two\n",
  });
  // Local takes only folders: a repo URL there is refused with where it belongs, and nothing is added.
  await page.getByRole("button", { name: "Add a Folder" }).click();
  await page.getByLabel("Folder path").fill(pathToFileURL(extra).href);
  await page.getByRole("button", { name: "Add Folder", exact: true }).click();
  await expect(page.locator(".sources-status")).toHaveText(`${pathToFileURL(extra).href} is a repo URL; add it on the Remote tab`);
  expect(cliJson("package", "source", "list").map((source) => source.id)).not.toContain("uiextra");
  // Remote takes only repos: the folder source's own folder is refused there.
  await page.getByRole("tab", { name: /Remote/ }).click();
  await page.getByRole("button", { name: "Add Skills from GitHub" }).click();
  await page.getByLabel("GitHub URL").fill(folder);
  await page.getByRole("button", { name: "Add Repo", exact: true }).click();
  await expect(page.locator(".sources-status")).toHaveText(`${folder} is a folder on this computer; add it on the Local tab`);
  await page.getByRole("button", { name: "Add Skills from GitHub" }).click();
  await page.getByLabel("GitHub URL").fill(pathToFileURL(extra).href);
  await expect(page.getByLabel("Source id")).toHaveValue("ui-extra");
  await page.getByLabel("Source id").fill("uiextra");
  await page.getByRole("button", { name: "Add Repo", exact: true }).click();
  await expect(page.getByRole("tab", { name: /Remote/ })).toHaveAttribute("aria-selected", "true");
  // The unverified-source warning waits for the install preview, where the choice is made.
  await expect(page.locator(".sources-status")).toHaveText("Added uiextra: 2 packages.");
  expect(cliJson("package", "source", "list").map((source) => source.id)).toContain("uiextra");
  // The card lists the repo's packages, and follows a refresh.
  await expect(sourceRow(page, "uiextra").locator(".item-label")).toHaveText(["UI Extra", "UI Extra Two"]);
  const extraSecond = commit(extra, {
    "packages/uiextra/rules.md": "## UI extra v2\n",
    "packages/uiextrathree/package.config.json": manifest("uiextrathree", "UI Extra Three"),
    "packages/uiextrathree/rules.md": "## UI extra three\n",
  });
  await sourceAction(page, "uiextra", "Refresh");
  await expect(page.locator(".sources-status")).toHaveText(`uiextra is now at ${extraSecond.slice(0, 12)}.`);
  await expect(sourceRow(page, "uiextra").locator(".item-label")).toHaveCount(3);
  await expect(sourceRow(page, "uiextra")).toContainText("UI Extra Three");
  expect(cliJson("package", "source", "list").find((source) => source.id === "uiextra").revision).toBe(extraSecond);
  // Install All: one preview of every package, confirmed once; each is then its own install.
  await sourceRow(page, "uiextra").getByRole("button", { name: "Install all from uiextra" }).click();
  await expect(dialog(page).locator(".package-preview-entry")).toHaveCount(3);
  await expect(dialog(page)).toContainText("uiextra/uiextra");
  await expect(dialog(page)).toContainText("uiextra/uiextratwo");
  await dialog(page).getByRole("button", { name: "Install and Turn On 3", exact: true }).click();
  await expect(dialog(page)).toBeHidden();
  for (const id of ["uiextra", "uiextratwo", "uiextrathree"]) expect(listed(id)).toMatchObject({ installed: true, active: true, revision: extraSecond });
  // Nothing left to install, so the button goes.
  await expect(sourceRow(page, "uiextra").getByRole("button", { name: "Install all from uiextra" })).toHaveCount(0);
  expect(cli("package", "remove", "uiextratwo").status).toBe(0);
  expect(cli("package", "remove", "uiextrathree").status).toBe(0);
  await page.reload();
  await sourceAction(page, "uiextra", "Remove");
  await dialog(page).getByLabel("Keep its installed packages, usable without a source").check();
  await dialog(page).getByRole("button", { name: "Remove Source" }).click();
  await expect(dialog(page)).toBeHidden();
  await expect(sourceRow(page, "uiextra")).toHaveCount(0);
  expect(listed("uiextra")).toMatchObject({ installed: true, available: false });
  expect(cli("package", "remove", "uiextra").status).toBe(0);

  // CLI: remove the GitHub source. Portal: remove the folder source. Each shows in the other.
  expect(cli("package", "source", "remove", "uiteam").status).toBe(0);
  await page.reload();
  await expect(sourceRow(page, "uiteam")).toHaveCount(0);
  await page.getByRole("tab", { name: /Local/ }).click();
  await sourceAction(page, "uifolder", "Remove");
  await dialog(page).getByRole("button", { name: "Remove Source" }).click();
  await expect(dialog(page)).toBeHidden();
  await expect(sourceRow(page, "uifolder")).toHaveCount(0);
  expect(cliJson("package", "source", "list").map((source) => source.id).sort()).toEqual(["builtin", "local"]);
  expect(fs.existsSync(path.join(folder, "uifolderpkg", "package.config.json"))).toBe(true);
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
    ok("package", "source", "add", folder, "--id", "stfolder");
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
      ok("package", "source", "add", root, "--id", id);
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

    // A preview that returns after Cancel does not reopen the dialog.
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    await page.route("**/api/packages/install-preview**", async (route) => {
      await held;
      await route.continue();
    });
    const previewResponse = page.waitForResponse("**/api/packages/install-preview**");
    await card(page, "St Kept").getByRole("checkbox", { name: "St Kept" }).dispatchEvent("click");
    await expect(dialog(page)).toContainText("Reading what it would install");
    await dialog(page).getByRole("button", { name: "Cancel" }).click();
    await expect(dialog(page)).toBeHidden();
    // Closing the preview without installing leaves the switch off.
    await expect(card(page, "St Kept").getByRole("checkbox", { name: "St Kept" })).not.toBeChecked();
    release();
    // The late answer has arrived in full, and the page has had a turn to act on it.
    await (await previewResponse).finished();
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));
    await expect(dialog(page)).toBeHidden();
    await page.unroute("**/api/packages/install-preview**");

    await page.getByRole("tab", { name: /Local/ }).click();
    await expect(card(page, "local/stshadow").locator(".package-state-note")).toHaveText("Hidden by stshade/stshadow");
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

test("adding a repo with one package opens its install preview", async ({ page }) => {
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
    // Nothing to choose between, so the preview opens on its own; confirming installs it and turns it on.
    await expect(dialog(page)).toContainText("uisingle/uisingle");
    await dialog(page).getByRole("button", { name: "Install and Turn On", exact: true }).click();
    await expect(dialog(page)).toBeHidden();
    expect(listed("uisingle")).toMatchObject({ installed: true, active: true });
    await expect(card(page, "UI Single").getByRole("checkbox", { name: "UI Single" })).toBeChecked();
  } finally {
    removeOwned({ packages: ["uisingle"], sources: ["uisingle"] });
  }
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
  await expect(page.getByRole("button", { name: "Add a Folder" })).toBeVisible();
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
