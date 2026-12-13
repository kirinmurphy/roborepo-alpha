// Repository sources in the browser: the
// first-run states on Home, Runtime, and Plans — Enable auto-discovery primary, Add a folder
// secondary, one call to action at a time — and the Manage repositories dialog against the real
// hermetic server, where auto-discovery starts off.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test, expect } from "@playwright/test";
import { pickFolder } from "./helpers.mjs";

const ENABLE = "Auto-discover active repos";

test.describe("first-run repository states", () => {
  test("Home with nothing known and auto-discovery off shows only the two onboarding banners", async ({ page }) => {
    await routeHome(page, { repositories: [], autoDiscovery: { enabled: false } });
    await page.route("**/api/config", (route) => route.fulfill({ json: { harnesses: [{ id: "claude", displayName: "Claude Code" }], machineHarnesses: [], packages: [] } }));
    await page.goto("/");
    await expect(page.locator("#home-harness-banner portal-notice")).toBeVisible();
    await expect(page.locator(".auto-discovery-prompt").getByRole("button", { name: ENABLE })).toBeVisible();
    await expect(page.locator(".repository-empty-state")).toHaveCount(0);
    await expect(page.locator(".home-heading")).toBeHidden();
    await expect(page.getByRole("link", { name: "Manage Repos" })).toBeHidden();
  });

  test("Home with nothing found yet and auto-discovery on drops the Enable action", async ({ page }) => {
    await routeHome(page, { repositories: [], autoDiscovery: { enabled: true } });
    await page.goto("/");
    const empty = page.locator(".repository-empty-state");
    await expect(empty).toContainText("Start a dev server in any repo and it appears here.");
    await expect(empty.getByRole("button", { name: ENABLE })).toHaveCount(0);
    await expect(empty.getByRole("button", { name: "Add a folder" })).toBeVisible();
  });

  test("Home can still render the retained mock view when explicitly supplied", async ({ page }) => {
    await page.route("**/api/home", async (route) => {
      const data = await (await route.fetch()).json();
      const template = data.repositories[0];
      const mockRepositories = [
        ["git:github.com/example/shared-stack-fixture", "shared-stack-fixture"],
        ["git:github.com/example/multi-member-fixture", "multi-member-fixture"],
        ["git:github.com/example/idle-checkout-fixture", "idle-checkout-fixture"],
      ].map(([repositoryId, displayName], index) => ({
        ...template,
        repositoryId,
        urlKey: `mock-repository-${index + 1}`,
        displayName,
        fixture: true,
      }));
      await route.fulfill({ json: { ...data, autoDiscovery: { enabled: false }, repositories: mockRepositories } });
    });
    await page.goto("/");

    await expect(page.locator(".auto-discovery-prompt")).toContainText("RoboRepo can observe active apps and remember the repos they use across HTTP activity and Docker containers.");
    await expect(page.locator(".auto-discovery-prompt [data-notice-icon] portal-icon")).toHaveAttribute("name", "info");
    await expect(page.locator(".home-mock-disclaimer")).toContainText("These are mocked versions of what you will see");
    await expect(page.locator("#home-sync-status")).toHaveText("Synced");
    expect(await page.locator(".repository-card").count()).toBe(3);
    for (const name of ["Mock: Shared Compose stack", "Mock: Multi-member app", "Mock: Idle checkout"]) {
      const card = page.locator(".repository-card", { has: page.getByRole("heading", { name, exact: true }) });
      await expect(card).toBeVisible();
      await expect(card.locator("[data-slot=mock-badge]")).toHaveText("mock");
    }
    expect(await page.locator(".home-auto-discovery").evaluate((node) => node.nextElementSibling?.classList.contains("home-heading"))).toBe(true);
  });

  test("Runtime with auto-discovery off offers Enable, and Enable posts the consent", async ({ page }) => {
    await page.route("**/api/developer-runtime", (route) => route.fulfill({
      json: {
        generatedAt: new Date().toISOString(),
        refresh: { state: "refreshing", startedAt: new Date().toISOString(), error: null, generation: 0 },
        capabilities: { discovery: "supported", platform: "mock" },
        warnings: [],
        projects: [],
        composeProjects: [],
        unmatchedInstances: [],
        repositories: [],
        inactiveProjects: [],
        hiddenRepositories: [],
        hiddenCount: 0,
        settings: { aliases: [], associations: [], hidden: [] },
        autoDiscovery: { enabled: false },
      },
    }));
    await page.route("**/api/repositories/sources/auto-discovery/enabled", (route) => route.fulfill({
      json: { revision: 2, loadError: null, autoDiscovery: { id: "auto-discovery", enabled: true, repositoryCount: 0 }, sources: [], repositories: [] },
    }));
    await page.goto("/runtime");
    const cta = page.locator("#auto-discovery-cta");
    await expect(cta.getByRole("button", { name: ENABLE })).toBeVisible();
    await expect(page.locator("#content")).toBeEmpty();
    const enable = page.waitForRequest((request) => request.url().endsWith("/api/repositories/sources/auto-discovery/enabled"));
    await cta.getByRole("button", { name: ENABLE }).click();
    expect((await enable).postDataJSON()).toEqual({ enabled: true });
  });

  for (const [step, scans, plans, title] of [
    ["no repositories", [], [], "Add a repo"],
    ["repositories not scanned", [{ repositoryId: "local:aaaaaaaaaaaaaaaa", state: "unavailable", planCount: 0, checkoutCount: 0 }], [], "Not scanned yet: 1 repository"],
    ["no plans found", [{ repositoryId: "local:aaaaaaaaaaaaaaaa", state: "scanned", planCount: 0, checkoutCount: 1 }], [], "No plans found in 1 repository"],
  ]) {
    test(`Plans shows one call to action when ${step}`, async ({ page }) => {
      await page.route("**/api/plans", async (route) => {
        const data = await (await route.fetch()).json();
        await route.fulfill({ json: { ...data, plans, repositories: [], repositoryScans: scans, autoDiscovery: { enabled: false }, planSuitePackage: { ...data.planSuitePackage, available: true, enabled: true } } });
      });
      await page.goto("/plans");
      const onboarding = page.locator("#plans-onboarding");
      if (step === "no repositories") await expect(onboarding.getByText(title, { exact: true })).toBeVisible();
      else await expect(onboarding.getByRole("heading", { name: title })).toBeVisible();
      await expect(page.locator("#package-banner")).toBeHidden();
      await expect(page.locator("#groups")).toBeEmpty();
      if (step === "no repositories") {
        await expect(page.locator("#plans-header")).toBeHidden();
        await expect(onboarding.getByRole("button", { name: "Manage Repos" })).toBeVisible();
        await expect(onboarding.getByRole("button")).toHaveCount(1);
      } else {
        await expect(page.locator("#plans-header")).toBeVisible();
        await expect(onboarding.getByRole("button", { name: ENABLE })).toHaveCount(0);
        await onboarding.getByRole("link", { name: "Manage Repos" }).click();
        await expect(page.locator("#repository-sources-dialog")).toBeVisible();
      }
    });
  }
});

test.describe("Manage repositories dialog", () => {
  let projects;
  test.beforeAll(() => {
    projects = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "portal-ui-sources-")));
    const repo = path.join(projects, "dialog-fixture");
    fs.mkdirSync(repo, { recursive: true });
    spawnSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  });
  test.afterAll(() => fs.rmSync(projects, { recursive: true, force: true }));

  test("adds a folder, explains how its repositories were found, ignores and restores one, and removes the folder", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("link", { name: "Manage Repos" }).click();
    const dialog = page.locator("#repository-sources-dialog");
    await expect(dialog.getByRole("button", { name: ENABLE })).toBeVisible();
    await expect(dialog.getByRole("button", { name: /Pin|Unpin/ })).toHaveCount(0);

    const findMore = dialog.getByRole("button", { name: "Find more repos" });
    await findMore.click();
    await expect(findMore).toBeHidden();
    await expect(dialog.locator("folder-picker")).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(findMore).toBeVisible();
    await findMore.click();
    await pickFolder(dialog.locator("folder-picker"), projects);
    await dialog.getByRole("button", { name: "Add folder" }).click();
    const folder = dialog.locator("[data-slot=folders] li", { hasText: projects });
    await expect(folder).toContainText("Healthy");
    await expect(folder).toContainText("1 repo");
    const row = dialog.locator("[data-slot=repositories] li", { hasText: "dialog-fixture" });
    await expect(row).toContainText(`in /${path.basename(projects)}`);

    await row.getByRole("button", { name: "Ignore Repo" }).click();
    await expect(dialog.locator("[data-slot=repositories] li", { hasText: "dialog-fixture" })).toHaveCount(0);
    await dialog.getByText("Ignored (1)").click();
    await dialog.locator("[data-slot=ignored] li", { hasText: "dialog-fixture" }).getByRole("button", { name: "Restore" }).click();
    await expect(dialog.locator("[data-slot=repositories] li", { hasText: "dialog-fixture" })).toBeVisible();

    await folder.getByRole("button", { name: "Remove" }).click();
    await expect(dialog.locator("[data-slot=folders] li")).toHaveCount(0);
    await expect(dialog.locator("[data-slot=repositories] li", { hasText: "dialog-fixture" })).toContainText("no current source", { timeout: 5000 });

  });

  // The picker only reaches folders that exist; one it can't open says why and keeps the folder in
  // view as the choice. Relative and `..` paths are covered by portal-folders-route-check.
  test("a folder the picker can't open says why and keeps the current folder", async ({ page }) => {
    const missing = path.join(projects, "not-there-yet");
    await page.goto("/");
    await page.getByRole("link", { name: "Manage Repos" }).click();
    const dialog = page.locator("#repository-sources-dialog");
    await dialog.getByRole("button", { name: "Find more repos" }).click();
    const picker = dialog.locator("folder-picker");
    await pickFolder(picker, projects);
    await picker.evaluate((el, target) => el.open(target), missing);
    await expect(picker.locator(".folder-picker-status")).toHaveText("That folder doesn't exist.");
    expect(await picker.evaluate((el) => el.value)).toBe(projects);
  });

  // The system's folder window opens on the server; here the server's answer is stubbed, so no real
  // window opens. It opens as soon as the add form does; a cancel chooses nothing, and the folder
  // chosen on the next try is the one added.
  test("the system's folder window opens with the add form, and the folder chosen there is added", async ({ page }) => {
    const fixture = path.join(projects, "dialog-fixture");
    const answers = [{ cancelled: true }, { path: fixture }];
    const starts = [];
    await page.route("**/api/folders/native", (route) => {
      if (route.request().method() === "GET") return route.fulfill({ json: { available: true } });
      starts.push(route.request().postDataJSON().start);
      return route.fulfill({ json: answers.shift() });
    });
    await page.goto("/");
    await page.getByRole("link", { name: "Manage Repos" }).click();
    const dialog = page.locator("#repository-sources-dialog");
    await dialog.getByRole("button", { name: "Find more repos" }).click();
    const picker = dialog.locator("folder-picker");
    await expect.poll(() => starts).toEqual(["~"]);
    await expect(picker.getByText("No folder chosen")).toBeVisible();
    await expect(picker.getByRole("button", { name: "Up one folder" })).toBeHidden();
    await expect(dialog.getByRole("button", { name: "Add folder" })).toBeDisabled();
    await picker.getByRole("button", { name: "Choose Folder…" }).click();
    await expect(picker.getByRole("button", { name: "Choose Another Folder…" })).toBeVisible();
    expect(await picker.evaluate((el) => el.value)).toBe(fixture);
    expect(starts).toEqual(["~", "~"]);
    await dialog.getByRole("button", { name: "Add folder" }).click();
    const added = dialog.locator("[data-slot=folders] li");
    await expect(added.locator("[data-slot=path]")).toHaveAttribute("title", fixture);
    await added.getByRole("button", { name: "Remove" }).click();
    await expect(added).toHaveCount(0);
  });

  test("where the system can't show a folder window, the picker browses in the page", async ({ page }) => {
    await page.route("**/api/folders/native", (route) => route.fulfill({ json: { available: false, reason: "No display." } }));
    await page.goto("/");
    await page.getByRole("link", { name: "Manage Repos" }).click();
    const dialog = page.locator("#repository-sources-dialog");
    await dialog.getByRole("button", { name: "Find more repos" }).click();
    const picker = dialog.locator("folder-picker");
    await expect(picker.getByRole("button", { name: "Up one folder" })).toBeVisible();
    await expect(picker.getByRole("button", { name: /^Choose/ })).toBeHidden();
    await pickFolder(picker, projects);
  });

  test("a folder is chosen by opening it in the picker", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("link", { name: "Manage Repos" }).click();
    const dialog = page.locator("#repository-sources-dialog");
    await dialog.getByRole("button", { name: "Find more repos" }).click();
    const picker = dialog.locator("folder-picker");
    await pickFolder(picker, projects);
    const fixture = picker.getByRole("button", { name: /dialog-fixture/ });
    await expect(fixture).toContainText("Git");
    await fixture.click();
    await expect(picker.locator("[aria-current=location]")).toHaveText("dialog-fixture");
    await picker.getByRole("button", { name: "Up one folder" }).click();
    await expect(picker.locator("[aria-current=location]")).toHaveText(path.basename(projects));
    await dialog.getByRole("button", { name: "Add folder" }).click();
    const folder = dialog.locator("[data-slot=folders] li");
    await expect(folder).toHaveCount(1);
    await expect(folder.locator("[data-slot=path]")).toHaveAttribute("title", projects);
    await folder.getByRole("button", { name: "Remove" }).click();
    await expect(folder).toHaveCount(0);
  });

  // While the picker opens a folder, Add waits, so it never adds the folder just left.
  test("Add folder waits while the picker opens a folder", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("link", { name: "Manage Repos" }).click();
    const dialog = page.locator("#repository-sources-dialog");
    await dialog.getByRole("button", { name: "Find more repos" }).click();
    const picker = dialog.locator("folder-picker");
    await pickFolder(picker, projects);
    const add = dialog.getByRole("button", { name: "Add folder" });
    await expect(add).toBeEnabled();
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    await page.route(/\/api\/folders\?path=.*dialog-fixture/, async (route) => {
      await held;
      await route.fallback();
    });
    await picker.getByRole("button", { name: /dialog-fixture/ }).click();
    await expect(add).toBeDisabled();
    release();
    await expect(picker.locator("[aria-current=location]")).toHaveText("dialog-fixture");
    await expect(add).toBeEnabled();
  });

  test("keeps the title fixed while a tall dialog body scrolls and shows full paths on hover", async ({ page }) => {
    await page.setViewportSize({ width: 760, height: 800 });
    await routeRepositorySources(page, crowdedSourcesPayload());
    await page.goto("/");
    await page.getByRole("link", { name: "Manage Repos" }).click();

    const dialog = page.getByRole("dialog", { name: "Manage Repos" });
    const body = dialog.locator(".repository-sources-body");
    await expect.poll(() => body.evaluate((node) => node.scrollHeight > node.clientHeight)).toBe(true);
    const heading = dialog.getByRole("heading", { name: "Manage Repos" });
    const before = await heading.boundingBox();
    await body.evaluate((node) => { node.scrollTop = node.scrollHeight; });
    const after = await heading.boundingBox();
    expect(Math.abs(after.y - before.y)).toBeLessThan(1);

    const pathNode = dialog.locator("[data-slot=folders] [data-slot=path]").first();
    await expect(pathNode).toHaveAttribute("title", crowdedSourcesPayload().sources[0].displayPath);
    await expect(pathNode.locator(".sources-path-tail")).toHaveText("repository-with-a-distinctive-name");
  });

  test("keeps the close button visible and avoids horizontal overflow in a short narrow window", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 560 });
    await routeRepositorySources(page, crowdedSourcesPayload());
    await page.goto("/");
    const initialTheme = await page.locator("html").getAttribute("data-theme");
    await page.getByRole("button", { name: "Toggle theme" }).click();
    await expect(page.locator("html")).not.toHaveAttribute("data-theme", initialTheme);
    await page.getByRole("link", { name: "Manage Repos" }).click();

    const dialog = page.getByRole("dialog", { name: "Manage Repos" });
    await expect.poll(() => dialog.evaluate((node) => node.scrollHeight > node.clientHeight)).toBe(true);
    await dialog.evaluate((node) => { node.scrollTop = node.scrollHeight; });
    const close = dialog.getByRole("button", { name: "Close" });
    await expect(close).toBeInViewport();
    expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    await expect(dialog).toBeVisible();
  });

  test("wipes the repository list after confirmation", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("link", { name: "Manage Repos" }).click();
    const dialog = page.getByRole("dialog", { name: "Manage Repos" });
    await expect(dialog.locator("[data-slot=repositories] li")).not.toHaveCount(0);
    await expect(dialog.locator(".sources-auto-actions").getByRole("button", { name: "Clear All Repos" })).toBeVisible();

    let confirmationMessage;
    page.once("dialog", (browserDialog) => {
      confirmationMessage = browserDialog.message();
      browserDialog.accept();
    });
    await dialog.getByRole("button", { name: "Clear All Repos" }).click();
    expect(confirmationMessage).toContain("Clear all repos?");
    await expect(dialog.locator("[data-slot=repositories] li")).toHaveCount(0);
    await expect(dialog.locator("[data-slot=repositories-empty]")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Clear All Repos" })).toBeHidden();
  });
});

// Serves the real /api/home response with its repository list and auto-discovery state replaced.
async function routeHome(page, overrides) {
  await page.route("**/api/home", async (route) => {
    const data = await (await route.fetch()).json();
    await route.fulfill({ json: { ...data, unresolvedActivity: [], ...overrides } });
  });
}

async function routeRepositorySources(page, payload) {
  await page.route("**/api/repositories/sources", (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: payload });
    return route.continue();
  });
}

function crowdedSourcesPayload() {
  const longPath = "~/projects/a-very-long-folder-name/another-long-folder/repository-with-a-distinctive-name";
  return {
    revision: 1,
    loadError: null,
    autoDiscovery: { id: "auto-discovery", enabled: false, repositoryCount: 0 },
    repositories: Array.from({ length: 10 }, (_, index) => ({
      repositoryId: `local:${String(index).padStart(16, "0")}`,
      displayName: `repository-${index + 1}`,
      visibility: "visible",
      pinned: false,
      foundBy: [longPath],
    })),
    sources: Array.from({ length: 10 }, (_, index) => ({
      id: `src-${String(index).padStart(8, "0")}`,
      kind: "directory",
      displayPath: index === 0 ? longPath : `~/projects/source-${index + 1}`,
      enabled: true,
      status: { state: "healthy", repositoryCount: 1, message: null },
    })),
  };
}
