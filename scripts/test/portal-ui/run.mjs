#!/usr/bin/env node
// Portal UI browser suite driver.
//
// Boots the REAL portal server the hermetic way — temp HOME + ROBOREPO_STATE_ROOT, a
// PORTAL_READY_FILE ready-file, and `web --no-open --port 0 --allow-zero-port` — the
// same recipe scripts/test/test-cli.sh uses around its portal HTTP block. The server is a
// sibling process (not a Playwright webServer fixture), so the suite exercises the exact startup
// path a user gets from `roborepo web`, and the port comes from the ready-file so nothing is
// hard-coded. The server also never sees the host's installed harnesses
// (host-harness-isolation.mjs), so every machine runs the suite the way CI does.
//
// Skips (exit 0) with a visible `skip:` line when the Chromium browser is not installed, so a
// machine that has never run `npx playwright install chromium` still gets a green, honest result.
// Under CI (CI=true) a missing browser fails instead: CI installs it, so a skip there would hide
// that the suite never ran.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createFakeGh, fakeGitHubState, withoutGhSignIn } from "../lib/fake-gh.mjs";
import { guardPortal } from "../lib/portal-cleanup.mjs";
import { hostHarnessIsolationEnv } from "./host-harness-isolation.mjs";
import {
  defaultRegistry,
  recordDiscovery,
  upsertRepository,
  writeRegistry,
} from "../../../modules/repositories/index.mjs";
import { ensureDevDependencies } from "./ensure-deps.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..", "..");

// Install this checkout's dev dependencies first: a static import of Playwright would fail (or load
// another checkout's copy) before this line could run.
if (!ensureDevDependencies(repoRoot)) process.exit(1);
const { chromium } = await import("@playwright/test");

const browserPath = chromium.executablePath();
if (!fs.existsSync(browserPath)) {
  if (process.env.CI === "true") {
    console.error(`FAIL: portal UI browser suite cannot run: chromium not installed on a CI runner (${browserPath})`);
    process.exit(1);
  }
  console.log(
    "skip: portal UI browser suite (chromium not installed; run `npx playwright install chromium`)",
  );
  process.exit(0);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "portal-ui-"));
const readyFile = path.join(tmp, "portal.ready");
const stateDir = path.join(tmp, ".roborepo");
// Seeded as seen now: a fixed date ages the repository out of Home's list 30 days later
// (AGE_OUT_MS in modules/repositories/lifecycle.mjs) and every Home test then fails.
const seededAt = new Date().toISOString();
const registry = defaultRegistry();
upsertRepository(registry, {
  id: "git:github.com/example/roborepo",
  kind: "git",
  displayName: "RoboRepo",
  providerUrl: "https://github.com/example/roborepo",
  now: seededAt,
});
recordDiscovery(registry, "git:github.com/example/roborepo", {
  source: "manual",
  evidence: "configured-source",
  confidence: "high",
  now: seededAt,
});
writeRegistry({ stateRoot: stateDir, registry });
// The server reads branch protection through `gh`. A fake first on its PATH keeps every spec off
// GitHub; it starts unreachable, so only branch-protection.spec.mjs, which sets its state, sees a
// protection status. The fake is a POSIX executable, so Windows runs without it.
const fakeGh = process.platform === "win32" ? null : createFakeGh(tmp);
fakeGh?.setState(fakeGitHubState({ failure: "unreachable" }));
const isolation = hostHarnessIsolationEnv(tmp);
const fakeGhEnv = fakeGh ? { ...fakeGh.env, PATH: `${fakeGh.dir}${path.delimiter}${isolation.PATH}` } : {};
const cli = path.join(repoRoot, "scripts", "cli", "main.mjs");
// What the server sees of this machine. A spec that also drives the CLI (package-sources.spec.mjs)
// runs it with the same values, through PORTAL_UI_CLI_ENV, so both act on one state root.
const machineEnv = {
  ...isolation,
  HOME: tmp,
  // Plan saves commit to the plans store from this server. The temp HOME has no Git identity, and
  // on a CI runner Git cannot derive one from the hostname, so every save would fail there.
  GIT_AUTHOR_NAME: "Portal UI",
  GIT_AUTHOR_EMAIL: "portal-ui@example.invalid",
  GIT_COMMITTER_NAME: "Portal UI",
  GIT_COMMITTER_EMAIL: "portal-ui@example.invalid",
  ROBOREPO_STATE_ROOT: stateDir,
  // Plan fixtures use a local bare repository as their origin.
  ROBOREPO_ALLOW_LOCAL_GIT_REMOTES: "1",
  // Folder pickers open the system's folder window as soon as a dialog asks for a folder; on a
  // desktop that would put real windows in front of whoever runs the suite. Tests that need the
  // window stub its route.
  ROBOREPO_FOLDER_WINDOW: "off",
  ...fakeGhEnv,
};
const server = spawn(
  process.execPath,
  [cli, "web", "--no-open", "--port", "0", "--allow-zero-port"],
  {
    cwd: repoRoot,
    env: { ...withoutGhSignIn(process.env), ...machineEnv, PORTAL_READY_FILE: readyFile },
    stdio: ["ignore", "inherit", "inherit"],
  },
);

// The normal paths below stop the server, but a runner killed while blocked in spawnSync (or by
// SIGKILL) runs none of them; the watchdog stops the server once this process is gone.
guardPortal(server.pid);

let exited = false;
server.once("exit", (code) => {
  exited = true;
  if (code !== 0) {
    console.error(`portal server exited early (code ${code})`);
  }
});

function waitForReadyFile(timeoutMs = 15_000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      try {
        if (fs.existsSync(readyFile)) {
          const m = fs.readFileSync(readyFile, "utf8").match(/ready:(\d+)/);
          if (m) {
            const port = Number.parseInt(m[1], 10);
            if (Number.isInteger(port) && port > 0) return resolve(port);
          }
        }
      } catch {}
      if (exited) return reject(new Error("portal server exited before writing the ready file"));
      if (Date.now() - start > timeoutMs) return reject(new Error("timed out waiting for ready file"));
      setTimeout(check, 100);
    };
    check();
  });
}

async function main() {
  let port;
  try {
    port = await waitForReadyFile();
  } catch (err) {
    server.kill("SIGTERM");
    fs.rmSync(tmp, { recursive: true, force: true });
    console.error(`error: ${err.message}`);
    process.exit(1);
  }

  const baseURL = `http://127.0.0.1:${port}`;
  const pwCli = path.join(repoRoot, "node_modules", "playwright", "cli.js");
  const config = path.join(here, "playwright.config.mjs");
  const result = spawnSync(
    process.execPath,
    // Extra arguments pass through, e.g. `run.mjs repository-scope.spec.mjs` runs one spec.
    [pwCli, "test", "--config", config, ...process.argv.slice(2)],
    {
      cwd: repoRoot,
      env: { ...withoutGhSignIn(process.env), PORTAL_BASE_URL: baseURL, PORTAL_UI_CLI_ENV: JSON.stringify(machineEnv), ...(fakeGh?.env ?? {}) },
      stdio: "inherit",
    },
  );

  server.kill("SIGTERM");
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(result.status ?? 1);
}

main();
