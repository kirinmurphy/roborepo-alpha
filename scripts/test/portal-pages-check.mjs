#!/usr/bin/env node
// Portal routing manifest check.
//
// PAGES order defines the global nav (Home, Agents, Plans, Runtime, Settings).
// This check pins the manifest invariants that a future routing refactor could silently break:
// canonical paths, exactly one default page, and the nav order that theme.js renders from
// window.PORTAL_MANIFEST.
//
// Importing PAGES from portal-server.mjs also runs validateRouteTables() at module load, so an
// invalid route table fails loudly here even before any browser assertion.

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PAGES, PAGE_ROUTES, matchPortalPage, serializeInlineJson, startPortalServer } from "../../scripts/cli/portal-server.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");

// Canonical page map: order is the nav order, and each route is unique (no alias).
const EXPECTED = [
  { path: "/", id: "home", title: "Repos", dir: "home", default: true },
  { path: "/agents", id: "config", title: "Agents", dir: "config" },
  { path: "/plans", id: "plans", title: "Plans", dir: "plans" },
  { path: "/runtime", id: "developer-runtime", title: "Runtime", dir: "developer-runtime" },
  { path: "/settings", id: "settings", title: "Settings", dir: "settings" },
];

// The browser-safe manifest must expose exactly the path/id/title triples in PAGES order.
// pageManifest() (in portal-server.mjs) maps PAGES to this shape; asserting the derived shape
// keeps the browser-injected nav and the /api/portal/status payload honest to the same order.
assert.deepEqual(
  PAGES.map(({ path, id, title }) => ({ path, id, title })),
  EXPECTED.map(({ path, id, title }) => ({ path, id, title })),
  "PAGES-derived manifest must mirror PAGES in order with the browser-safe shape",
);

// Full PAGES shape (path, id, title, dir, default) matches the canonical map exactly. PAGES only
// sets `default` on the home entry; the other pages omit it (undefined), so compare with that
// optionality rather than demanding an explicit false.
assert.deepEqual(
  PAGES.map(({ path, id, title, dir, default: d }) => ({ path, id, title, dir, default: d })),
  EXPECTED.map(({ path, id, title, dir, default: d }) => ({ path, id, title, dir, default: d })),
  "PAGES must hold the canonical pages in nav order",
);

// Exactly one default page, and it is Home — `roborepo web` opens `/`.
const defaults = PAGES.filter((p) => p.default);
assert.equal(defaults.length, 1, "exactly one page must be marked default");
assert.equal(defaults[0].path, "/", "the default page must be Home at /");
assert.equal(defaults[0].id, "home", "the default page id must be home");

// Navigable pages have distinct paths and ids.
assert.equal(new Set(PAGES.map((p) => p.path)).size, PAGES.length, "every route must be unique");
assert.equal(new Set(PAGES.map((p) => p.id)).size, PAGES.length, "every page id must be unique");

// Each navigable page's index.html must exist on disk. Home is now repository-first and therefore
// owns a loading state plus a page-local module.
for (const page of PAGES) {
  const indexHtml = path.join(repoRoot, "portal", page.dir, "index.html");
  assert.ok(fs.existsSync(indexHtml), `portal/${page.dir}/index.html must exist`);
  const html = fs.readFileSync(indexHtml, "utf8");
  if (page.id === "home") {
    assert.ok(html.includes("{{LOADING}}"), "repository Home renders a first-load state");
    assert.ok(html.includes(`/portal/${page.dir}/app.js`), "repository Home loads its page module");
  }
}

// Runtime and Settings are lower-priority destinations: the header shows them only in its ⋮ menu.
assert.deepEqual(
  PAGES.filter((p) => p.secondary).map((p) => p.id),
  ["developer-runtime", "settings"],
  "only Runtime and Settings are secondary (menu-only) pages",
);

// The shared repository scope: exactly Plans and Agents read and keep ?repo=. Nav composition
// reads this flag from the browser manifest, so it must cross into it unchanged.
assert.deepEqual(
  PAGES.filter((p) => p.repositoryScope).map((p) => p.id),
  ["config", "plans"],
  "only Agents and Plans are scope-aware",
);
assert.equal(PAGES.some((p) => "outsideActivityScope" in p), false, "no page offers activity outside listed repos");
assert.equal(PAGES.some((p) => p.path === "/tokens"), false, "there is no Tokens page");

assert.equal(PAGES.length, 5, "dynamic detail must not enter the five-item navigation manifest");
assert.equal(PAGE_ROUTES.length, 6, "page-route table adds only the parked dynamic route");
// No compatibility route: the old Agents URL is not a page or a redirect.
assert.equal(matchPortalPage("/config"), null, "the old Agents URL /config is gone");
assert.equal(matchPortalPage("/agents")?.page.id, "config");
const detailRoute = PAGE_ROUTES.find((page) => page.path === "/repositories/:urlKey");
assert.ok(detailRoute, "repository detail route is registered");
assert.equal(detailRoute.navId, "home", "repository detail belongs to Home navigation");
assert.equal(detailRoute.redirect, "/", "the parked detail page redirects Home");
assert.ok(fs.existsSync(path.join(repoRoot, "portal", detailRoute.dir, "index.html")));
assert.equal(matchPortalPage("/repositories/roborepo").params.urlKey, "roborepo");
assert.equal(matchPortalPage("/repositories/hello%20world").params.urlKey, "hello world", "route params decode once");
assert.equal(matchPortalPage("/repositories/%E0%A4%A"), null, "malformed path encoding does not match");
assert.equal(matchPortalPage("/repositories/roborepo/extra"), null);
const inlineJson = serializeInlineJson({ routeParams: { urlKey: "</script><script>alert(1)</script>" } });
assert.equal(inlineJson.includes("</script>"), false, "decoded route parameters cannot end the inline manifest script");
assert.deepEqual(JSON.parse(inlineJson), { routeParams: { urlKey: "</script><script>alert(1)</script>" } });


// A real server on a free loopback port, with the handler a GET route once reached replaced by a
// trap: no GET may spend LLM quota, pages refuse to be framed, and only the portal's own origin
// and a named loopback host get through.
{
  let llmCalls = 0;
  const log = console.log;
  console.log = () => {};
  const port = await new Promise((resolve) => {
    const started = startPortalServer({ port: 0, loadInsightsLlm: () => { llmCalls += 1; return {}; }, onListening: (actual) => resolve({ actual, started }) });
  }).finally(() => { console.log = log; });
  const { actual, started: server } = port;
  // Raw requests: fetch() will not send a chosen Host or omit it.
  const request = (pathname, { method = "GET", headers = {}, host = `127.0.0.1:${actual}` } = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port: actual, path: pathname, method, setHost: false, headers: { ...(host ? { Host: host } : {}), ...headers } }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { body += chunk; });
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on("error", reject);
    req.end();
  });
  try {
    const page = await request("/agents");
    assert.equal(page.status, 200);
    assert.match(page.headers["content-type"], /^text\/html/);
    assert.equal(page.headers["content-security-policy"], "frame-ancestors 'none'", "a portal page refuses to render in a frame");
    assert.equal(page.headers["x-frame-options"], "DENY", "and says so to browsers that only read X-Frame-Options");

    for (const gone of ["/tokens", "/api/data", "/api/session", "/api/tokens/mock", "/api/telemetry/guide", "/api/telemetry/markers", "/api/telemetry/experiments", "/api/telemetry/analysis"]) {
      assert.equal((await request(gone)).status, 404, `GET ${gone} is not a route`);
    }

    const llm = await request("/api/insights-llm");
    assert.equal(llm.status, 404, "GET /api/insights-llm is not a route");
    assert.equal(llmCalls, 0, "and runs no AI CLI");

    // Node answers 400 to an HTTP/1.1 request with no Host before the portal sees it; the portal's
    // own check covers the HTTP/1.0 form. Either way the page is not served.
    assert.ok([400, 403].includes((await request("/agents", { host: null })).status), "a request with no Host header is refused");
    assert.equal((await request("/agents", { host: "evil.example" })).status, 403, "a non-loopback Host is refused");

    // A mutation from another local origin stops at the origin check; the portal's own origin
    // gets past it and stops at the token check instead.
    const post = (origin) => request("/api/config/packages", { method: "POST", headers: { Origin: origin, "Content-Length": "0" } });
    for (const origin of [`http://127.0.0.1:${actual + 1}`, "http://localhost", "http://localhost:3000", "https://example.com"]) {
      const refused = await post(origin);
      assert.equal(refused.status, 403);
      assert.match(refused.body, /cross-origin request rejected/, `a POST from ${origin} is refused as cross-origin`);
    }
    for (const origin of [`http://127.0.0.1:${actual}`, `http://localhost:${actual}`]) {
      assert.match((await post(origin)).body, /portal token required/, `a POST from ${origin} passes the origin check`);
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

console.log("ok: portal page manifest (routes, default, nav order) checks passed");
