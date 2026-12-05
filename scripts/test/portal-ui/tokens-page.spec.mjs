import { test, expect } from "@playwright/test";

// The Tokens page on the demo report: four sections that lead with what to change, and one
// collapsed Explore holding everything else.

const SECTIONS = ["Where your tokens go", "Do next", "What goes with problems", "Did your change work"];

// The demo report served as live data on a machine whose setup is complete: tracking on, a harness
// active, its hooks in place. This is the page without any setup notice above the report.
async function routeReadyDemo(page, { versioned = false } = {}) {
  const demo = await (await page.request.get("/api/tokens/mock")).json();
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

test("the page leads with four sections and keeps the rest collapsed", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.stack || error.message));
  await page.setViewportSize({ width: 1280, height: 900 });
  await routeReadyDemo(page);
  await page.goto("/tokens");
  await expect(page.locator("#do-next-actions article").first()).toBeVisible();
  for (const name of SECTIONS) await expect(page.getByRole("heading", { name, exact: true, level: 2 })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Are you over-testing?" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Identifiable waste" })).toHaveCount(0);
  // No headline share of usage labelled as waste anywhere above Explore.
  await expect(page.locator("#tokenscontent")).not.toContainText(/identifiable waste/i);
  await expect(page.locator("#where-tokens-go")).not.toContainText(/waste/i);

  const explore = page.locator("#explore");
  await expect(explore).not.toHaveAttribute("open", "");
  await expect(page.getByRole("heading", { name: "What loads at startup", exact: true })).toBeHidden();

  // The four sections fit in two screens, and the first two in one. Measured with no setup
  // notice showing: those sit above the report only until setup is complete.
  await expect(page.locator("#tokensbanner-stack")).toBeHidden();
  await expect(page.locator("#tokens-hook-readiness")).toBeHidden();
  const top = async (locator) => (await locator.boundingBox()).y + await page.evaluate(() => window.scrollY);
  expect(await top(explore.locator("summary").first())).toBeLessThanOrEqual(1800);
  expect(await top(page.getByRole("heading", { name: "What goes with problems", exact: true, level: 2 }))).toBeLessThanOrEqual(900);
  // The harness and model table sits in Explore, not among the sections.
  await expect(page.getByRole("heading", { name: "Compare setups", exact: true })).toBeHidden();
  expect(errors).toEqual([]);
});

test("where your tokens go splits tokens three ways beside three figures", async ({ page }) => {
  const report = await (await page.request.get("/api/tokens/mock")).json();
  await page.goto("/tokens");
  const section = page.locator("#where-tokens-go");
  for (const label of ["Re-read context", "New context", "Output"]) await expect(section.locator("#composition-legend")).toContainText(label);
  const all = report.composition.all;
  expect(all.input + all.cache_creation + all.cache_read + all.output).toBe(all.total);
  await expect(section.locator("#composition-figures")).toContainText("Tokens this week");
  await expect(section.locator("#composition-figures")).toContainText(`Held by the ${report.composition.concentration.largest_count} largest sessions`);
  await expect(section.locator("#composition-figures")).toContainText("Median startup context");
});

test("do next shows at most three ranked actions and the copied prompt names them in order", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const report = await (await page.request.get("/api/tokens/mock")).json();
  await page.goto("/tokens");
  const cards = page.locator("#do-next-actions article");
  await expect(cards.first()).toBeVisible();
  const titles = await cards.locator("h3").allTextContents();
  expect(titles.length).toBeGreaterThan(0);
  expect(titles.length).toBeLessThanOrEqual(3);
  expect(titles).toEqual(report.insights.map((action) => action.title));
  await expect(cards.first()).toContainText("tokens at stake");

  // The prompt control sits under the actions it hands over.
  const copy = page.locator("#do-next").getByRole("button", { name: "Copy agent prompt" });
  await expect(copy).toBeVisible();
  await copy.click();
  const prompt = await page.evaluate(() => navigator.clipboard.readText());
  const positions = titles.map((title) => prompt.indexOf(title));
  expect(positions.every((position) => position !== -1)).toBe(true);
  expect(positions).toEqual([...positions].sort((a, b) => a - b));
  expect(prompt).toContain("Re-read context");
});

test("mark as tried opens the change dialog with the action's title filled in", async ({ page }) => {
  const demo = await routeReadyDemo(page);
  await page.goto("/tokens");
  const action = demo.insights.find((entry) => entry.watching_kinds.length) ?? demo.insights[0];
  await page.getByRole("button", { name: `Mark as tried: ${action.title}`, exact: true }).click();
  const dialog = page.locator("#condition-change-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("What changed")).toHaveValue(action.title);
  for (const kind of ["spike", "loop", "read-warning", "over-testing"]) {
    const box = dialog.locator(`[name="watching"][value="${kind}"]`);
    if (action.watching_kinds.includes(kind)) await expect(box).toBeChecked();
    else await expect(box).not.toBeChecked();
  }
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
});

test("compare setups, in explore, shows a count instead of a figure below the minimum cohort", async ({ page }) => {
  await page.goto("/tokens");
  await page.locator("#explore > summary").click();
  await expect(page.locator("#explore").getByRole("heading", { name: "Compare setups", exact: true })).toBeVisible();
  const table = page.locator("#compare-setups table");
  await expect(table.getByRole("columnheader", { name: "Median tokens per session" })).toBeVisible();
  await expect(table.getByRole("columnheader", { name: "Tokens per tool call" })).toBeVisible();
  const thin = table.getByRole("row", { name: /claude-haiku-4-5/ });
  await expect(thin).toContainText("more evidence needed (1 of 10)");
  await expect(thin.locator("[data-median]")).toHaveText("—");
  const enough = table.getByRole("row", { name: /claude-opus-4-8/ });
  await expect(enough).toContainText("enough sessions");
  await expect(enough.locator("[data-median]")).not.toHaveText("—");
});

// Section 3 on the demo report: the conditions with a clear difference, more problems first, each
// with a change to try that "Mark as tried" carries into the change dialog.
test("what goes with problems names a change to try per condition and marks it as tried", async ({ page }) => {
  const demo = await routeReadyDemo(page);
  await page.goto("/tokens");
  const section = page.locator("#problem-conditions");
  const rows = section.locator("#problem-conditions-more > li");
  await expect(rows).toHaveCount(3);
  await expect(rows.first()).toContainText("Model");
  await expect(rows.first()).toContainText("claude-opus-4-8");
  await expect(rows.first()).toContainText("more read warnings");
  await expect(rows.first()).toContainText(/\d+ of \d+ sessions with it · \d+ of \d+ without/);
  await expect(rows.first()).toContainText("To try: Run similar tasks on a model other than claude-opus-4-8.");
  await expect(section.locator("#problem-conditions-fewer")).toContainText("demo-context-rules");
  await expect(section.locator("#problem-conditions-caveat")).toBeHidden();

  const repoRow = rows.filter({ hasText: "payments-api" });
  const change = "Review what payments-api loads: its instruction files and project skills";
  await repoRow.getByRole("button", { name: `Mark as tried: ${change}`, exact: true }).click();
  const dialog = page.locator("#condition-change-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("What changed")).toHaveValue(change);
  const repo = demo.conditions.comparisons.find((row) => row.dimension === "repo" && row.value.endsWith("payments-api")).value;
  await expect(dialog.locator('[name="repository"]')).toHaveValue(repo);
  await expect(dialog.locator('[name="watching"][value="read-warning"]')).toBeChecked();
  await expect(dialog.locator('[name="watching"][value="spike"]')).not.toBeChecked();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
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
  await expect(page.locator("#do-next-actions article").first()).toBeVisible();
  expect(allRepoFetches).toBe(0);
  await page.locator("#do-next").getByRole("button", { name: "Copy agent prompt" }).click();
  await expect.poll(() => allRepoFetches).toBe(1);
  // The copy finishes after the all-repos fetch, so wait for the clipboard rather than read it once.
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain(`This report covers only my sessions in the repo ${listed.displayName}.`);
  const prompt = await page.evaluate(() => navigator.clipboard.readText());
  expect(prompt).toContain("changes to my global setup");
  expect(prompt).toContain(`Sessions: 3 in this repo, of ${demo.sessions.length} across all repos`);
});

test("explore holds the detail: one packages-and-skills card and a token-share line per tool table", async ({ page }) => {
  await page.goto("/tokens");
  await page.locator("#explore > summary").click();
  await expect(page.locator("#explore")).toHaveAttribute("open", "");
  const cards = page.locator("#condition-cards");
  await expect(cards.getByRole("heading", { name: "Packages and skills", exact: true })).toHaveCount(1);
  await expect(cards.getByRole("heading", { name: "Configured packages", exact: true })).toHaveCount(0);
  await expect(cards.getByRole("heading", { name: "Available skills", exact: true })).toHaveCount(0);
  for (const key of ["spike-prone", "group-cost"]) {
    const panel = page.locator(`#invest-sections details[data-sec-key="${key}"]`);
    await panel.locator("summary").click();
    await expect(panel.locator(".token-share-line")).toContainText(/Measured tool results cover .* of all tokens/);
  }
  await expect(page.getByRole("heading", { name: "Flagged tokens", exact: true })).toBeVisible();
});

test("the startup inventory lists packages largest first and links to the Agents page", async ({ page }) => {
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
  await page.goto("/tokens");
  await page.locator("#explore > summary").click();
  const rows = page.locator("#explore-startup-inventory .startup-inventory-rows li");
  await expect(rows).toHaveCount(expected.length);
  expect(await rows.locator("a").allTextContents()).toEqual(expected);
  await expect(rows.first()).toContainText("~4,200 tokens");
  // The same list opens under the action that asks for it.
  const underAction = page.locator("#do-next-actions article").filter({ hasText: "Trim what loads every call" }).locator("details");
  await underAction.locator("summary").click();
  expect(await underAction.locator(".startup-inventory-rows a").allTextContents()).toEqual(expected);
  await rows.first().locator("a").click();
  await expect(page).toHaveURL(/\/agents$/);
});

test("a new report version keeps Explore and the panel the user opened", async ({ page }) => {
  await routeReadyDemo(page, { versioned: true });
  await page.goto("/tokens");
  await page.locator("#explore > summary").click();
  const opened = page.locator("#invest-sections details[data-sec-key]").first();
  await opened.locator("summary").click();
  await expect(opened).toHaveAttribute("open", "");
  // Tag the current element so the assertion below runs against the rebuilt one: each new version
  // replaces every panel, and the replacement must carry the user's state, not the default.
  await opened.evaluate((node) => { node.dataset.beforePoll = ""; });
  await expect(page.locator("#invest-sections details[data-before-poll]")).toHaveCount(0, { timeout: 8000 });
  await expect(opened).toHaveAttribute("open", "");
  await expect(page.locator("#explore")).toHaveAttribute("open", "");
});

// Sessions recorded before each model response was counted once: the page says so under the
// figures and under Compare setups, naming the harness from the report, and warns on spike
// comparisons only.
test("overstated sessions are named, left out of compare setups, and flagged on spike comparisons", async ({ page }) => {
  const demo = await routeReadyDemo(page);
  const overstated = structuredClone(demo);
  overstated.composition.overstated = { sessions: 3, tokens: 9_000_000, harnesses: ["claude"] };
  overstated.harness_display_names = { ...overstated.harness_display_names, claude: "Claude Code" };
  overstated.conditions.comparisons.push({ ...overstated.conditions.comparisons.find((row) => row.dimension === "model"), value: "spiky-model", event_kind: "spike",
    with_affected: 9, with_condition: 20, without_affected: 3, without_condition: 30, with_rate: 0.45, without_rate: 0.1, relative_delta: 3.5, comparison_available: true, percent_available: true });
  const change = overstated.conditions.changes[0];
  change.comparisons = [{ ...change.comparisons[0], event_kind: "spike" }, { ...change.comparisons[0], event_kind: "loop" }];
  await page.unroute("**/api/data");
  await page.route("**/api/data", (route) => route.fulfill({ json: overstated }));
  await page.goto("/tokens");

  await expect(page.locator("#composition-overstated")).toHaveText(/^3 sessions from Claude Code recorded before each model response was counted once/);
  await expect(page.locator("#compare-setups-left-out")).toHaveText(/^Left out: 3 sessions from Claude Code/);
  await expect(page.locator("#problem-conditions-caveat")).toHaveText(/^Spike comparisons include 3 sessions from Claude Code/);
  const spikeRow = page.locator("#problem-conditions-more > li").filter({ hasText: "spiky-model" });
  await expect(spikeRow.locator("[data-inflated]")).toBeVisible();
  await expect(page.locator("#problem-conditions-more > li").filter({ hasText: "read warnings" }).first().locator("[data-inflated]")).toBeHidden();
  const verdicts = page.locator(`#change-${encodeURIComponent(change.marker.marker_id)} [data-change-verdicts] > *`);
  await expect(verdicts.nth(0).locator("p")).toContainText("can come from the counting fix");
  await expect(verdicts.nth(1).locator("p")).not.toContainText("counting fix");

  await page.unroute("**/api/data");
  await page.route("**/api/data", (route) => route.fulfill({ json: demo }));
  await page.reload();
  await expect(page.locator("#do-next-actions article").first()).toBeVisible();
  await expect(page.locator("#composition-overstated")).toBeHidden();
  await expect(page.locator("#compare-setups-left-out")).toBeHidden();
  await expect(page.locator("#problem-conditions-caveat")).toBeHidden();
  await expect(page.locator("#condition-changes")).not.toContainText("counting fix");
});
