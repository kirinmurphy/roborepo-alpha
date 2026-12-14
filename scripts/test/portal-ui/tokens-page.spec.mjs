import { test, expect } from "@playwright/test";

// The Tokens page on the demo report: a headline and a list of changes worth making, grouped by
// status, with everything behind them in a collapsed "All data".

const HIDDEN_KEY = "roborepo.tokens.hidden-actions";

// The demo report served as live data on a machine whose setup is complete: tracking on, a harness
// active, its hooks in place. This is the page without any setup notice above the report, and the
// one where "Mark as tried" can record a change. `report` replaces the demo report when given.
async function routeReadyDemo(page, { versioned = false, report = null } = {}) {
  const demo = report ?? await (await page.request.get("/api/tokens/mock")).json();
  const config = await (await page.request.get("/api/config")).json();
  config.telemetry = { ...config.telemetry, enabled: true };
  config.machineHarnesses = [{ id: "claude", enabled: true, confidence: "confirmed" }];
  await page.route("**/api/config", (route) => route.fulfill({ json: config }));
  await page.route("**/api/config/hooks/**", (route) => route.fulfill({ json: { supported: false } }));
  await page.route("**/api/settings", async (route) => {
    const setup = await (await route.fetch()).json();
    setup.telemetry.enabled = true;
    setup.harnesses.active = [{ id: "claude", displayName: "Claude Code", enabled: true, confidence: "confirmed" }];
    await route.fulfill({ json: setup });
  });
  let version = 0;
  await page.route("**/api/data", (route) => route.fulfill({ json: versioned ? { ...demo, version: String(++version) } : demo }));
  return demo;
}

const row = (page, title) => page.locator("#change-list details.change-row").filter({ has: page.locator("[data-title]", { hasText: title }) });
const group = (page, name) => page.locator("#change-list section.change-group").filter({ has: page.getByRole("heading", { name, exact: true, level: 2 }) });

// Clears the "Not for me" marks once per tab, so a reload inside a test keeps what the test hid.
async function clearHidden(page) {
  await page.addInitScript((key) => {
    if (sessionStorage.getItem("hidden-cleared")) return;
    localStorage.removeItem(key);
    sessionStorage.setItem("hidden-cleared", "1");
  }, HIDDEN_KEY);
}

test("the To do list is visible without scrolling, each row with its share bar, and All data starts closed", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.stack || error.message));
  await page.setViewportSize({ width: 1280, height: 900 });
  await clearHidden(page);
  const demo = await routeReadyDemo(page);
  await page.goto("/tokens");
  const todo = demo.insights.filter((action) => action.status === "todo");
  await expect(page.locator("#tokensmeta")).toHaveText(/^\S+ tokens · .+ – .+\d+ sessions$/);
  const todoGroup = group(page, "To do");
  for (const action of todo) await expect(row(page, action.title)).toBeInViewport();
  expect(await todoGroup.locator("[data-title]").allTextContents()).toEqual(todo.map((action) => action.title));
  const top = row(page, todo[0].title);
  await expect(top.locator("[data-percent]")).toHaveText(/^\d+%$/);
  await expect(top.locator("summary [data-tokens]")).toHaveText(/^~\S+$/);
  // The bar's fill is the action's share of all tokens.
  const fill = await top.locator("[data-share] [data-fill]").evaluate((node) => node.style.width);
  expect(Number.parseFloat(fill)).toBeCloseTo(todo[0].share * 100, 0);
  await expect(page.locator("#all-data")).not.toHaveAttribute("open", "");
  await expect(page.locator("#tokensbanner-stack")).toBeHidden();
  expect(errors).toEqual([]);
});

test("the demo report shows every status and every verdict word", async ({ page }) => {
  await clearHidden(page);
  await routeReadyDemo(page);
  await page.goto("/tokens");
  const list = page.locator("#change-list");
  await expect(group(page, "To do")).toBeVisible();
  // Trying shows sessions collected as a figure; the full label is the badge's tooltip.
  const collecting = group(page, "Trying").locator(".change-status.collecting");
  await expect(collecting).toHaveText("◔ 1/10");
  await expect(collecting).toHaveAttribute("title", "Collecting: 1 of 10 sessions since the change");
  // The checks that need nothing sit on one closed line of symbols and counts.
  const others = list.locator("details.change-others");
  await expect(others.locator("> summary")).toHaveText(/^✓ \d+ worked · ✓ \d+ fine · ○ \d+ not measured$/);
  const chips = others.locator(".change-chip");
  await expect(chips.first()).toBeHidden();
  await others.locator("> summary").click();
  for (const group of ["done", "checked", "not_measured"]) await expect(others.locator(`.change-chip[data-group="${group}"]`).first()).toBeVisible();
  // A not-measured chip says why on hover.
  await expect(others.locator('.change-chip[data-group="not_measured"]').first()).toHaveAttribute("title", /\S/);
  // An action tried before is back in To do, with a badge for how the attempt went.
  const tried = group(page, "To do").locator(".change-status.no_change");
  await expect(tried).toHaveText(/^= \w+ \d+$/);
  await expect(tried).toHaveAttribute("title", /Tried \w+ \d+: no clear change/);
  await page.locator("#all-data > summary").click();
  const changes = page.locator("#condition-changes");
  for (const word of ["Worked", "No clear change", "Got worse", "Collecting", "Can't judge"]) await expect(changes).toContainText(word);
});

test("no heading renders for an empty group", async ({ page }) => {
  const demo = await (await page.request.get("/api/tokens/mock")).json();
  const only = { ...demo.insights.find((action) => action.status === "todo"), note: null, attempt: null };
  const report = { ...demo, insights: [only], conditions: { ...demo.conditions, changes: [] } };
  await clearHidden(page);
  await routeReadyDemo(page, { report });
  await page.goto("/tokens");
  await expect(group(page, "To do")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Trying", exact: true })).toHaveCount(0);
  await expect(page.locator("#change-list details.change-others")).toHaveCount(0);
});

test("with nothing to do the list says so", async ({ page }) => {
  const demo = await (await page.request.get("/api/tokens/mock")).json();
  const report = { ...demo, insights: demo.insights.map((action) => ({ ...action, status: "checked", note: null, attempt: null })) };
  await clearHidden(page);
  await routeReadyDemo(page, { report });
  await page.goto("/tokens");
  await expect(page.locator("#change-list .change-empty")).toHaveText("✓ Nothing to fix right now");
  await expect(page.getByRole("heading", { name: "To do", exact: true })).toHaveCount(0);
});

test("an opened row shows the fix as steps, and the evidence line stays closed over its sessions", async ({ page }) => {
  await clearHidden(page);
  const demo = await routeReadyDemo(page);
  await page.goto("/tokens");
  const action = demo.insights.find((entry) => entry.status === "todo" && entry.sessions?.length);
  const opened = row(page, action.title);
  await opened.locator("summary [data-title]").click();
  expect(action.steps.length).toBeGreaterThan(1);
  await expect(opened.getByRole("list", { name: "How to fix it" }).locator("> li")).toHaveText(action.steps);
  const source = opened.locator("details.change-source");
  await expect(source.locator("> summary")).toHaveText(`▸${action.evidence}`);
  await expect(source.locator(".change-session").first()).toBeHidden();
  await source.locator("> summary").click();
  await expect(source.locator(".change-session")).toHaveCount(action.sessions.length);
});

test("mark as tried records the action and moves its row to Trying", async ({ page }) => {
  await clearHidden(page);
  const demo = await routeReadyDemo(page);
  const action = demo.insights.find((entry) => entry.status === "todo" && entry.metric);
  // After the save the report comes back with the action collecting sessions.
  const tried = { ...demo, version: "after-mark", insights: demo.insights.map((entry) => entry.kind === action.kind
    ? { ...entry, status: "trying", note: null, attempt: { marker_id: "mark_new", title: action.title, effective_at: new Date().toISOString(), status: { state: "collecting", label: "Collecting: 0 of 10 sessions since the change", detail: "" } } }
    : entry) };
  let posted = null;
  await page.route("**/api/telemetry/markers", async (route) => {
    posted = route.request().postDataJSON();
    await page.unroute("**/api/data");
    await page.route("**/api/data", (dataRoute) => dataRoute.fulfill({ json: tried }));
    await route.fulfill({ json: { ok: true, marker: { marker_id: "mark_new" } } });
  });
  await page.goto("/tokens");
  // One click records it: no dialog to confirm.
  await row(page, action.title).getByRole("button", { name: `Mark as tried: ${action.title}`, exact: true }).click();
  await expect(page.locator("#condition-change-dialog")).not.toBeVisible();
  expect(posted).toMatchObject({ type: "change", title: action.title, action_kind: action.kind, metric: action.metric });
  await expect(group(page, "Trying").locator("[data-title]", { hasText: action.title })).toBeVisible();
  await expect(group(page, "To do").locator("[data-title]", { hasText: action.title })).toHaveCount(0);
});

test("a refused mark as tried says why and can be tried again", async ({ page }) => {
  await clearHidden(page);
  const demo = await routeReadyDemo(page);
  const action = demo.insights.find((entry) => entry.status === "todo");
  await page.route("**/api/telemetry/markers", (route) => route.fulfill({ status: 400, json: { ok: false, error: "unknown marker action_kind: x" } }));
  await page.goto("/tokens");
  const button = row(page, action.title).getByRole("button", { name: `Mark as tried: ${action.title}`, exact: true });
  await button.click();
  await expect(row(page, action.title)).toContainText("Could not record the change: unknown marker action_kind: x");
  await expect(button).toBeEnabled();
});

test("an opened row stays open when a new report version arrives", async ({ page }) => {
  await clearHidden(page);
  const demo = await routeReadyDemo(page, { versioned: true });
  await page.goto("/tokens");
  const title = demo.insights.find((action) => action.status === "todo").title;
  const opened = row(page, title);
  await opened.locator("summary [data-title]").click();
  await expect(opened).toHaveAttribute("open", "");
  // Tag the current element so the assertion below runs against the rebuilt one.
  await opened.evaluate((node) => { node.dataset.beforePoll = ""; });
  await expect(page.locator("#change-list details[data-before-poll]")).toHaveCount(0, { timeout: 8000 });
  await expect(opened).toHaveAttribute("open", "");
});

test("not for me moves a row under Other checks, and Show brings it back", async ({ page }) => {
  await clearHidden(page);
  const demo = await routeReadyDemo(page);
  await page.goto("/tokens");
  const action = demo.insights.find((entry) => entry.status === "todo");
  await row(page, action.title).locator("summary [data-title]").click();
  await page.getByRole("button", { name: `Not for me: ${action.title}`, exact: true }).click();
  await expect(row(page, action.title)).toHaveCount(0);
  const others = page.locator("#change-list details.change-others");
  const hidden = others.locator('.change-chip[data-group="hidden"]');
  await expect(others.locator("> summary")).toContainText("⊘ 1 hidden");
  await expect(hidden).toHaveText(`⊘ ${action.name} Show`);
  await page.reload();
  await expect(hidden).toContainText(action.name);
  await others.locator("> summary").click();
  await hidden.getByRole("button", { name: `Show ${action.name}`, exact: true }).click();
  await expect(row(page, action.title)).toHaveCount(1);
  await expect(hidden).toHaveCount(0);
});

test("the copied prompt names the To do actions in order and leaves out a hidden one", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await clearHidden(page);
  const demo = await routeReadyDemo(page);
  await page.goto("/tokens");
  const todo = demo.insights.filter((action) => action.status === "todo");
  const [hiddenAction, ...shown] = todo;
  await row(page, hiddenAction.title).locator("summary [data-title]").click();
  await page.getByRole("button", { name: `Not for me: ${hiddenAction.title}`, exact: true }).click();
  await page.getByRole("button", { name: "Copy agent prompt" }).click();
  // The click returns before the copy finishes; wait until the clipboard holds the prompt.
  let prompt = "";
  await expect.poll(async () => (prompt = await page.evaluate(() => navigator.clipboard.readText()))).toContain("=== TO DO");
  const positions = shown.map((action) => prompt.indexOf(action.title));
  expect(positions.every((position) => position !== -1)).toBe(true);
  expect(positions).toEqual([...positions].sort((a, b) => a - b));
  expect(prompt).not.toContain(hiddenAction.title);
  expect(prompt).toContain("=== TRYING");
});

test("the list names no harness when the report has no rate limit", async ({ page }) => {
  await clearHidden(page);
  const demo = await routeReadyDemo(page);
  expect(demo.codex_provider_rate_limits ?? null).toBeNull();
  const config = await (await page.request.get("/api/config")).json();
  const names = (config.harnesses ?? []).flatMap((harness) => [harness.id, harness.displayName]).filter(Boolean);
  expect(names.length).toBeGreaterThan(0);
  await page.goto("/tokens");
  await expect(group(page, "To do")).toBeVisible();
  for (const selector of [".changes-top", "#change-list"]) {
    const text = await page.locator(selector).innerText();
    for (const name of names) expect(text.toLowerCase()).not.toContain(name.toLowerCase());
  }
  await expect(page.locator("#rate-limit-line")).toBeHidden();
});

test("All data holds the recorded changes, the comparison cards and setups", async ({ page }) => {
  await page.goto("/tokens");
  const allData = page.locator("#all-data");
  await allData.locator("> summary").click();
  await expect(allData.getByRole("heading", { name: "Recorded changes", exact: true })).toBeVisible();
  await expect(allData.getByRole("button", { name: "+ Mark a change", exact: true })).toBeVisible();
  const cards = page.locator("#condition-cards");
  await expect(cards.getByRole("heading", { name: "Packages and skills", exact: true })).toHaveCount(1);
  await expect(cards.getByRole("heading", { name: "Configured packages", exact: true })).toHaveCount(0);

  await allData.locator(".fulldata > summary").click();
  const table = page.locator("#compare-setups table");
  await expect(table.getByRole("columnheader", { name: "Tokens per tool call" })).toBeVisible();
  const thin = table.getByRole("row", { name: /claude-haiku-4-5/ });
  await expect(thin).toContainText("more evidence needed (1 of 10)");
  await expect(thin.locator("[data-median]")).toHaveText("—");
  await expect(page.getByRole("heading", { name: "Flagged tokens", exact: true })).toBeVisible();
});

// Findings inside All data: every title is its recommendation, and the spikes finding explains each spike.
test("All data leads each finding with its fix and explains each spike", async ({ page }) => {
  await page.goto("/tokens");
  await page.locator("#all-data > summary").click();
  const titles = await page.locator("#invest-sections .invest-title").allTextContents();
  expect(titles.length).toBeGreaterThan(0);
  for (const title of titles) expect(title).toMatch(/: \S/);
  const spikes = page.locator('#invest-sections details[data-sec-key="spikes"]');
  await spikes.locator("summary").click();
  const first = spikes.locator(".spike-row").first();
  await expect(first).toContainText(/\+\S+ tokens in one step/);
  await expect(first.locator(".spike-split")).toBeVisible();
});

// On a repo's page the prompt names the repo and sets it beside the report for all repos, fetched
// when the prompt is copied.
test("a repo's page copies a prompt for that repo beside all repos", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const demo = await routeReadyDemo(page);
  const repositories = await (await page.request.get("/api/repositories")).json();
  const listed = (repositories.repositories ?? repositories)[0];
  test.skip(!listed, "no listed repo to scope to");
  const scoped = { ...structuredClone(demo), sessions: demo.sessions.slice(0, 3) };
  await page.unroute("**/api/data");
  let allRepoFetches = 0;
  await page.route("**/api/data*", (route) => {
    const repo = new URL(route.request().url()).searchParams.get("repo");
    if (!repo) allRepoFetches += 1;
    return route.fulfill({ json: repo ? scoped : demo });
  });
  await page.goto(`/tokens?repo=${encodeURIComponent(listed.urlKey)}`);
  await expect(page.locator("#change-list details.change-row").first()).toBeVisible();
  expect(allRepoFetches).toBe(0);
  await page.getByRole("button", { name: "Copy agent prompt" }).click();
  await expect.poll(() => allRepoFetches).toBe(1);
  // The copy finishes after the all-repos fetch, so wait for the clipboard rather than read it once.
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain(`This report covers only my sessions in the repo ${listed.displayName}.`);
  const prompt = await page.evaluate(() => navigator.clipboard.readText());
  expect(prompt).toContain("changes to my global setup");
  expect(prompt).toContain(`Sessions: 3 in this repo, of ${demo.sessions.length} across all repos`);
});

test("the startup row lists packages largest first and links to the Agents page", async ({ page }) => {
  // The demo setup: three packages that add startup context, and the rest adding none.
  const config = await (await page.request.get("/api/config")).json();
  const sizes = [900, 4200, 1700];
  Object.values(config.contextCost.packages).forEach((cost, index) => { cost.activeStartupTokens = sizes[index] ?? 0; });
  await page.route("**/api/config", (route) => route.fulfill({ json: config }));
  const expected = Object.values(config.contextCost.packages)
    .filter((cost) => cost.activeStartupTokens > 0)
    .sort((a, b) => b.activeStartupTokens - a.activeStartupTokens || a.label.localeCompare(b.label))
    .map((cost) => cost.label);
  expect(expected).toHaveLength(3);
  await clearHidden(page);
  await page.goto("/tokens");
  const startup = row(page, "Trim what loads every call");
  await startup.locator("summary [data-title]").click();
  const rows = startup.locator(".startup-inventory-rows li");
  await expect(rows).toHaveCount(expected.length);
  expect(await rows.locator("a").allTextContents()).toEqual(expected);
  await expect(rows.first()).toContainText("~4k");
  await expect(rows.first()).toHaveAttribute("title", "~4,200 tokens");
  await rows.first().locator("a").click();
  await expect(page).toHaveURL(/\/agents$/);
});
