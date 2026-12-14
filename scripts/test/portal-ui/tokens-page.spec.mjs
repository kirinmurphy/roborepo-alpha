import { test, expect } from "@playwright/test";

// The Tokens page on the demo report: one card per problem, each the same shape, then one quiet
// line for every other check, with everything behind them in a collapsed "All data".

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

const list = (page) => page.locator("#change-list");
const card = (page, problem) => page.locator("#change-list article.issue-card").filter({ has: page.locator("[data-problem]", { hasText: problem }) });

// Clears the "Not for me" marks once per tab, so a reload inside a test keeps what the test hid.
async function clearHidden(page) {
  await page.addInitScript((key) => {
    if (sessionStorage.getItem("hidden-cleared")) return;
    localStorage.removeItem(key);
    sessionStorage.setItem("hidden-cleared", "1");
  }, HIDDEN_KEY);
}

async function copiedText(page) {
  // The click returns before the copy finishes; wait until the clipboard holds a prompt.
  let text = "";
  await expect.poll(async () => (text = await page.evaluate(() => navigator.clipboard.readText()))).toContain("=== THE PROBLEM ===");
  return text;
}

test("every card has the same shape: problem, size, fix, agent prompt, then closed evidence", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.stack || error.message));
  await page.setViewportSize({ width: 1280, height: 900 });
  await clearHidden(page);
  const demo = await routeReadyDemo(page);
  await page.goto("/tokens");
  await expect(page.locator("#tokensmeta")).toHaveText(/^\S+ tokens · .+ – .+\d+ sessions$/);
  const actions = [...demo.insights.filter((action) => action.status === "todo"), ...demo.insights.filter((action) => action.status === "trying")];
  const problems = await list(page).locator("article.issue-card [data-problem]").allTextContents();
  expect(problems.slice(0, actions.length)).toEqual(actions.map((action) => action.problem));
  await expect(card(page, actions[0].problem)).toBeInViewport();
  for (const action of actions) {
    const shown = card(page, action.problem);
    await expect(shown.locator("[data-size]")).toHaveText(/^\S+% of tokens · ~\S+$/);
    await expect(shown.locator(".issue-fix")).toHaveText(`Fix: ${action.change}`);
    await expect(shown.getByRole("button", { name: `Copy agent prompt: ${action.problem}` })).toBeVisible();
    await expect(shown.locator("details.issue-evidence")).not.toHaveAttribute("open", "");
  }
  // Findings no action card covers are cards of the same shape, without a size.
  const findings = list(page).locator("article.issue-card:not([data-action-kind])");
  expect(await findings.count()).toBeGreaterThan(0);
  await expect(findings.first().locator("[data-size]")).toHaveCount(0);
  await expect(findings.first().locator(".issue-fix")).toHaveText(/^Fix: \S/);
  await expect(page.locator("#all-data")).not.toHaveAttribute("open", "");
  await expect(page.locator("#tokensbanner-stack")).toBeHidden();
  expect(errors).toEqual([]);
});

test("the demo report shows every status and every verdict word", async ({ page }) => {
  await clearHidden(page);
  const demo = await routeReadyDemo(page);
  await page.goto("/tokens");
  const trying = demo.insights.find((action) => action.status === "trying");
  await expect(card(page, trying.problem).locator(".issue-status.collecting")).toHaveText("Trying · Collecting: 1 of 10 sessions since the change");
  await expect(card(page, trying.problem).getByRole("button", { name: /^Mark as tried/ })).toHaveCount(0);
  // An action tried before is back in To do, saying how the attempt went.
  await expect(list(page).locator(".issue-status.no_change")).toHaveText(/^Tried \w+ \d+: no clear change$/);
  // Every other check is one quiet line; a not-measured one says why on hover.
  const quiet = list(page).locator(".change-quiet");
  // The demo's checked actions all have finding cards, so it has no "Fine" part.
  for (const label of ["Worked:", "Not measured yet:"]) await expect(quiet).toContainText(label);
  await expect(quiet).not.toContainText("Fine:");
  const unmeasured = demo.insights.find((action) => action.status === "not_measured");
  await expect(quiet.getByText(unmeasured.name, { exact: true })).toHaveAttribute("title", unmeasured.unmeasured_reason);
  await page.locator("#all-data > summary").click();
  const changes = page.locator("#condition-changes");
  for (const word of ["Worked", "No clear change", "Got worse", "Collecting", "Can't judge"]) await expect(changes).toContainText(word);
});

test("with nothing to fix the list says so", async ({ page }) => {
  const demo = await (await page.request.get("/api/tokens/mock")).json();
  const report = { ...demo, spikes: [], loops: [], read_warnings: [], group_cost: [], insights: demo.insights.map((action) => ({ ...action, status: "checked", note: null, attempt: null })) };
  await clearHidden(page);
  await routeReadyDemo(page, { report });
  await page.route("**/api/config", async (route) => {
    const config = await (await route.fetch()).json();
    for (const cost of Object.values(config.contextCost?.packages ?? {})) cost.activeStartupTokens = 0;
    await route.fulfill({ json: config });
  });
  await page.goto("/tokens");
  await expect(list(page).locator(".change-empty")).toHaveText("Nothing to fix right now.");
  await expect(list(page).locator("article.issue-card")).toHaveCount(0);
});

test("a card's evidence opens to the numbers and the sessions behind it", async ({ page }) => {
  await clearHidden(page);
  const demo = await routeReadyDemo(page);
  await page.goto("/tokens");
  const action = demo.insights.find((entry) => entry.status === "todo" && entry.sessions?.length);
  const evidence = card(page, action.problem).locator("details.issue-evidence");
  await expect(evidence.locator(".change-session").first()).toBeHidden();
  await evidence.locator("> summary").click();
  await expect(evidence.locator(".issue-evidence-text").first()).toHaveText(action.evidence);
  await expect(evidence.locator(".change-session")).toHaveCount(action.sessions.length);
});

test("a card's prompt names that card's problem and fix, and no other card's", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await clearHidden(page);
  const demo = await routeReadyDemo(page);
  await page.goto("/tokens");
  const [first, second] = demo.insights.filter((action) => action.status === "todo");
  await card(page, second.problem).getByRole("button", { name: `Copy agent prompt: ${second.problem}` }).click();
  const prompt = await copiedText(page);
  expect(prompt).toContain(`Suggested fix: ${second.change}`);
  for (const step of second.steps) expect(prompt).toContain(`  - ${step}`);
  expect(prompt).not.toContain(first.problem);
});

test("mark as tried records the action and moves its card to Trying", async ({ page }) => {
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
  await card(page, action.problem).getByRole("button", { name: `Mark as tried: ${action.problem}`, exact: true }).click();
  await expect(page.locator("#condition-change-dialog")).not.toBeVisible();
  expect(posted).toMatchObject({ type: "change", title: action.title, action_kind: action.kind, metric: action.metric });
  await expect(card(page, action.problem).locator(".issue-status")).toHaveText("Trying · Collecting: 0 of 10 sessions since the change");
});

test("a refused mark as tried says why and can be tried again", async ({ page }) => {
  await clearHidden(page);
  const demo = await routeReadyDemo(page);
  const action = demo.insights.find((entry) => entry.status === "todo");
  await page.route("**/api/telemetry/markers", (route) => route.fulfill({ status: 400, json: { ok: false, error: "unknown marker action_kind: x" } }));
  await page.goto("/tokens");
  const button = card(page, action.problem).getByRole("button", { name: `Mark as tried: ${action.problem}`, exact: true });
  await button.click();
  await expect(card(page, action.problem)).toContainText("Could not record the change: unknown marker action_kind: x");
  await expect(button).toBeEnabled();
});

test("opened evidence stays open when a new report version arrives", async ({ page }) => {
  await clearHidden(page);
  const demo = await routeReadyDemo(page, { versioned: true });
  await page.goto("/tokens");
  const problem = demo.insights.find((action) => action.status === "todo").problem;
  const evidence = card(page, problem).locator("details.issue-evidence");
  await evidence.locator("> summary").click();
  await expect(evidence).toHaveAttribute("open", "");
  // Tag the current element so the assertion below runs against the rebuilt one.
  await evidence.evaluate((node) => { node.dataset.beforePoll = ""; });
  await expect(page.locator("#change-list details[data-before-poll]")).toHaveCount(0, { timeout: 8000 });
  await expect(evidence).toHaveAttribute("open", "");
});

test("not for me moves a card to the Hidden part of the quiet line, and Show brings it back", async ({ page }) => {
  await clearHidden(page);
  const demo = await routeReadyDemo(page);
  await page.goto("/tokens");
  const action = demo.insights.find((entry) => entry.status === "todo");
  await page.getByRole("button", { name: `Not for me: ${action.problem}`, exact: true }).click();
  await expect(card(page, action.problem)).toHaveCount(0);
  const quiet = list(page).locator(".change-quiet");
  await expect(quiet).toContainText(`Hidden: ${action.name} Show`);
  await page.reload();
  await quiet.getByRole("button", { name: `Show ${action.name}`, exact: true }).click();
  await expect(card(page, action.problem)).toHaveCount(1);
  await expect(quiet).not.toContainText("Hidden:");
});

test("the list names no harness when the report has no rate limit", async ({ page }) => {
  await clearHidden(page);
  const demo = await routeReadyDemo(page);
  expect(demo.codex_provider_rate_limits ?? null).toBeNull();
  const config = await (await page.request.get("/api/config")).json();
  const names = (config.harnesses ?? []).flatMap((harness) => [harness.id, harness.displayName]).filter(Boolean);
  expect(names.length).toBeGreaterThan(0);
  await page.goto("/tokens");
  await expect(list(page).locator("article.issue-card").first()).toBeVisible();
  // Card text only: the evidence quotes session titles, which are the user's own words.
  for (const selector of [".changes-top", "#change-list .issue-head", "#change-list .issue-fix", "#change-list .change-quiet"]) {
    const text = (await page.locator(selector).allInnerTexts()).join("\n");
    for (const name of names) expect(text.toLowerCase()).not.toContain(name.toLowerCase());
  }
  await expect(page.locator("#rate-limit-line")).toBeHidden();
});

test("All data holds the recorded changes, the comparison cards, setups and tool cost, one level deep", async ({ page }) => {
  await page.goto("/tokens");
  const allData = page.locator("#all-data");
  await allData.locator("> summary").click();
  await expect(allData.getByRole("heading", { name: "Recorded changes", exact: true })).toBeVisible();
  await expect(allData.getByRole("button", { name: "+ Mark a change", exact: true })).toBeVisible();
  const cards = page.locator("#condition-cards");
  await expect(cards.getByRole("heading", { name: "Packages and skills", exact: true })).toHaveCount(1);
  await expect(cards.getByRole("heading", { name: "Configured packages", exact: true })).toHaveCount(0);
  const table = page.locator("#compare-setups table");
  await expect(table.getByRole("columnheader", { name: "Tokens per tool call" })).toBeVisible();
  const thin = table.getByRole("row", { name: /claude-haiku-4-5/ });
  await expect(thin).toContainText("more evidence needed (1 of 10)");
  await expect(thin.locator("[data-median]")).toHaveText("—");
  await expect(page.getByRole("heading", { name: "Flagged tokens", exact: true })).toBeVisible();
  await expect(page.locator("#explore-tool-cost .cost-table")).toBeVisible();
});

test("the spikes card explains each spike in its evidence", async ({ page }) => {
  await clearHidden(page);
  await routeReadyDemo(page);
  await page.goto("/tokens");
  const spikes = list(page).locator('article.issue-card[data-finding-keys~="spikes"]');
  await expect(spikes.locator("[data-problem]")).toHaveText(/spike|step/);
  await spikes.locator("details.issue-evidence > summary").click();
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
  const first = list(page).locator("article.issue-card").first();
  await expect(first).toBeVisible();
  expect(allRepoFetches).toBe(0);
  await first.getByRole("button", { name: /^Copy agent prompt/ }).click();
  await expect.poll(() => allRepoFetches).toBe(1);
  // The copy finishes after the all-repos fetch, so wait for the clipboard rather than read it once.
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain(`This report covers only my sessions in the repo ${listed.displayName}.`);
  const prompt = await page.evaluate(() => navigator.clipboard.readText());
  expect(prompt).toContain("changes to my global setup");
  expect(prompt).toContain(`Sessions: 3 in this repo, of ${demo.sessions.length} across all repos`);
});

test("the startup card's evidence lists packages largest first and links to the Agents page", async ({ page }) => {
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
  const startup = list(page).locator('article.issue-card[data-action-kind="startup_context"]');
  await startup.locator("details.issue-evidence > summary").click();
  const rows = startup.locator(".startup-inventory-rows li");
  await expect(rows).toHaveCount(expected.length);
  expect(await rows.locator("a").allTextContents()).toEqual(expected);
  await expect(rows.first()).toContainText("~4k");
  await expect(rows.first()).toHaveAttribute("title", "~4,200 tokens");
  await rows.first().locator("a").click();
  await expect(page).toHaveURL(/\/agents$/);
});
