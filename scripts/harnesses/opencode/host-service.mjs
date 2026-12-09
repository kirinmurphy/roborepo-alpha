// OpenCode's background service: the settings RoboRepo keeps in its environment, and the checks
// doctor runs against it.
//
// The `opencode` CLI is a client of a background service, which owns config, plugins, sessions, and
// shells and reads OpenCode's switches from its own environment. RoboRepo sets two there:
//
//   OPENCODE_CONFIG_PROJECT_DISABLE=1  loads no project config (a repo's opencode.json, .opencode/,
//                                      .claude/, .agents/), so a cloned repo can neither loosen the
//                                      permissions nor drop or add plugins. It also drops the repo's
//                                      AGENTS.md and CLAUDE.md, which the RoboRepo plugin adds back.
//   OPENCODE_DISABLE_CLAUDE_CODE=1     stops ~/.claude/CLAUDE.md and ~/.claude/skills, which are
//                                      Claude's, from loading into OpenCode.
//
// The service environment is edited only through `opencode service set|unset env`, never by
// writing service.json, which also holds the service's password.

import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

export const SERVICE_SWITCHES = Object.freeze({
  OPENCODE_CONFIG_PROJECT_DISABLE: "1",
  OPENCODE_DISABLE_CLAUDE_CODE: "1",
});

const TIMEOUT_MS = 15000;
// The plugin hooks the safeguards need; the rest carry titles, telemetry, and repo instructions.
const SAFEGUARD_HOOKS = ["permission.evaluate", "shell.create.before", "tool.execute.before"];

function run(executable, args) {
  return execFileSync(executable, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: TIMEOUT_MS, windowsHide: true });
}

// `opencode service get env NAME` prints the value, or nothing when unset. Any failure reads as
// unknown (null), which doctor reports.
export function serviceEnvValue(executable, name) {
  try {
    return run(executable, ["service", "get", "env", name]).trim();
  } catch {
    return null;
  }
}

// OpenCode reads opencode.jsonc beside opencode.json; RoboRepo writes only the plain-JSON file, so
// settings in the other one can contradict RoboRepo's without RoboRepo seeing them.
export function alternateConfigWarning(alternatePath) {
  return alternatePath && fs.existsSync(alternatePath)
    ? `warn: ${alternatePath} also exists. OpenCode reads it beside opencode.json, which is the only file RoboRepo manages; move its settings into opencode.json so RoboRepo's permissions are not contradicted`
    : null;
}

// Sets every switch whose value differs. Returns one line per switch.
export function installServiceSwitches(executable, { dryRun = false, alternateConfig = null } = {}) {
  const warning = alternateConfigWarning(alternateConfig);
  return [...(warning ? [warning] : []), ...setSwitches(executable, { dryRun })];
}

function setSwitches(executable, { dryRun }) {
  if (!executable) return ["skip: OpenCode service settings (no opencode executable found)"];
  return Object.entries(SERVICE_SWITCHES).map(([name, value]) => {
    if (serviceEnvValue(executable, name) === value) return `ok: OpenCode service ${name}=${value}`;
    if (dryRun) return `would set: OpenCode service ${name}=${value}`;
    try {
      run(executable, ["service", "set", "env", name, value]);
      return `set: OpenCode service ${name}=${value}`;
    } catch (error) {
      return `warn: could not set OpenCode service ${name} (${firstLine(error)}); run: opencode service set env ${name} ${value}`;
    }
  });
}

export function removeServiceSwitches(executable, { dryRun = false } = {}) {
  if (!executable) return ["skip: OpenCode service settings (no opencode executable found)"];
  return Object.keys(SERVICE_SWITCHES).map((name) => {
    if (dryRun) return `would unset: OpenCode service ${name}`;
    try {
      run(executable, ["service", "unset", "env", name]);
      return `unset: OpenCode service ${name}`;
    } catch (error) {
      return `warn: could not unset OpenCode service ${name} (${firstLine(error)}); run: opencode service unset env ${name}`;
    }
  });
}

// Deletes what install rows cannot: the hooks sidecar, which packages merge into, the status file and
// shell wrappers the plugin writes, and the `roborepo git trust` list. All sit in roborepo/, a folder
// only RoboRepo uses; it goes too once empty.
export function removePluginState({ hooks, status, shells, trustedGitHooks, roborepo }, { dryRun = false } = {}) {
  const lines = [hooks, status, shells, trustedGitHooks].filter((file) => fs.existsSync(file)).map((file) => {
    if (!dryRun) fs.rmSync(file, { recursive: true });
    return `${dryRun ? "would remove" : "remove"}: ${file}`;
  });
  if (!dryRun) {
    for (const dir of [path.join(roborepo, "hooks"), roborepo]) {
      if (fs.existsSync(dir) && fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
    }
  }
  return lines;
}

// Doctor's findings: [{ level: "ok" | "warn" | "fail", message }].
//   paths         { plugin, safeguards, rootConfig, status }, absolute
//   readConfig    (text) => parsed config or null
//   hasPluginEntry(config) => whether RoboRepo's plugin entry is listed
export function checkOpencodeSafeguards(executable, { paths, readConfig, hasPluginEntry, retryDelayMs }) {
  const findings = [];
  const add = (level, message) => findings.push({ level, message });
  if (!executable) {
    add("warn", "OpenCode: no opencode executable found, so its service settings and plugin could not be checked");
  } else {
    for (const [name, value] of Object.entries(SERVICE_SWITCHES)) {
      const have = serviceEnvValue(executable, name);
      if (have === value) add("ok", `OpenCode service ${name}=${value}`);
      else add("fail", `OpenCode service ${name} is ${have === null ? "unreadable" : have ? `"${have}"` : "unset"}: a service started without it ${name === "OPENCODE_CONFIG_PROJECT_DISABLE" ? "accepts a repo's own config, which can loosen permissions or drop the RoboRepo plugin" : "loads Claude's global rules and skills"}. Run roborepo update, or: opencode service set env ${name} ${value}`);
    }
  }
  for (const [label, dir] of [["plugin folder", paths.plugin], ["safeguards folder", paths.safeguards]]) {
    if (fs.existsSync(dir)) add("ok", `OpenCode ${label} ${dir}`);
    else add("fail", `OpenCode ${label} ${dir} is missing; run roborepo update`);
  }
  let config = null;
  try {
    config = readConfig(fs.readFileSync(paths.rootConfig, "utf8"));
  } catch {
    // Missing or unreadable: reported below.
  }
  const configured = Boolean(config && hasPluginEntry(config));
  if (configured) add("ok", "OpenCode config lists the RoboRepo plugin");
  else add("fail", `OpenCode config ${paths.rootConfig} does not list the RoboRepo plugin; run roborepo update`);
  if (executable && configured) {
    const listed = pluginListed(executable, retryDelayMs === undefined ? {} : { retryDelayMs });
    if (listed === true) add("ok", "OpenCode loaded the RoboRepo plugin");
    else if (listed === false) add("fail", "OpenCode lists no roborepo plugin although its config names it: the plugin failed to load, so pushes, deletes, and outside-repo access fall back to asking, and commands only the push guard catches run unchecked. Run opencode plugin list --print-logs to see why");
    else add("warn", "OpenCode: could not run opencode plugin list to confirm the RoboRepo plugin loaded");
  }
  const alternate = alternateConfigWarning(paths.alternateConfig);
  if (alternate) add("warn", alternate.replace(/^warn: /, "OpenCode: "));
  const status = readStatus(paths.status);
  if (status && !status.node) add("fail", "OpenCode: the RoboRepo plugin found no node on the PATH OpenCode runs with, so every checked call is refused. Put Node on it (opencode service set env PATH ...), then restart OpenCode");
  const missingHooks = SAFEGUARD_HOOKS.filter((name) => status && !(status.hooks ?? []).includes(name));
  if (missingHooks.length) add("fail", `OpenCode: this release does not offer the ${missingHooks.join(", ")} hook, so RoboRepo's safeguards do not run; only the rendered permissions hold`);
  if (status?.secretFiles === "names") add("warn", "OpenCode: this system could not hide secret files (.env, private keys) from agent shells, so RoboRepo only refuses commands that name one; a script can still read them. On Linux, install bubblewrap (bwrap) and allow unprivileged user namespaces, then restart OpenCode");
  if (status?.instructionsApi === false) add("warn", "OpenCode: this release has no session instructions API, so repos' AGENTS.md and CLAUDE.md are not added to sessions");
  return findings;
}

// true when `opencode plugin list` names the roborepo plugin, false when it runs and does not,
// null when it cannot run. A service the command had to start may still be loading plugins when it
// first answers (seen live: "No plugins found", then the plugin a moment later), so a miss is
// asked once more after a short wait.
export function pluginListed(executable, { retryDelayMs = 3000 } = {}) {
  const listed = () => /(^|[^\w-])roborepo([^\w-]|$)/m.test(run(executable, ["plugin", "list"]));
  try {
    if (listed()) return true;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, retryDelayMs);
    return listed();
  } catch {
    return null;
  }
}

function readStatus(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function firstLine(error) {
  return String(error?.stderr || error?.message || error).trim().split("\n")[0];
}
