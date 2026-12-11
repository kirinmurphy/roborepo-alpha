// OpenCode's root config, ~/.config/opencode/opencode.json: merge, path edits, and MCP servers.
// Text in, text out; callers write through their own tracked writers.
//
// OpenCode reads the file as JSONC, but RoboRepo's editors write plain JSON and cannot keep
// comments or trailing commas. A file holding either is refused: left unchanged, with a message,
// rather than rewritten without them.
//
// RoboRepo owns two things in this file: the rules it wrote in the `permissions` and `policies`
// lists, which each permission render replaces and the person's own rules sit beside
// (own-rules.mjs), and its own plugin entry in `plugins`
// ({ package: "./roborepo/plugin", options: { env } }). The plugin entry's `options.env` is the
// environment the plugin adds to agent shells; packages reach it through the virtual key path
// ["agentShellEnv", NAME], so a config-patch needs no way to address an array entry.

import { combineRules, personRules, recordRules, RULE_LISTS } from "./own-rules.mjs";

export const ROBOREPO_PLUGIN_PACKAGE = "./roborepo/plugin";
export const AGENT_SHELL_ENV_KEY = "agentShellEnv";

// Parses the file strictly. `refusal` is set, and `value` null, for text OpenCode would read
// (JSONC) but RoboRepo cannot rewrite faithfully.
export function readOpencodeConfig(text) {
  if (!text || !text.trim()) return { value: {}, refusal: null };
  try {
    const value = JSON.parse(text);
    if (!isPlainObject(value)) return { value: null, refusal: "it is not a JSON object" };
    return { value, refusal: null };
  } catch {
    return { value: null, refusal: "it has comments, trailing commas, or other syntax plain JSON does not allow" };
  }
}

export function refusalMessage(refusal, target = "opencode.json") {
  return `roborepo: left ${target} unchanged: ${refusal}. RoboRepo writes plain JSON and would drop them. Until you remove them and run roborepo update, RoboRepo's permissions and safeguards are missing or out of date in OpenCode.`;
}

function render(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function isPlainObject(value) {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

// The index of RoboRepo's plugin entry in `plugins`, or -1.
export function roborepoPluginIndex(config) {
  if (!Array.isArray(config?.plugins)) return -1;
  return config.plugins.findIndex((entry) => isPlainObject(entry) && entry.package === ROBOREPO_PLUGIN_PACKAGE);
}

export function roborepoPluginEnv(config) {
  const index = roborepoPluginIndex(config);
  const env = index === -1 ? null : config.plugins[index].options?.env;
  return isPlainObject(env) ? env : {};
}

function renderedRules(config) {
  const index = roborepoPluginIndex(config);
  const record = index === -1 ? null : config.plugins[index].options?.renderedRules;
  return Array.isArray(record) ? record : [];
}

// Replaces the rules RoboRepo wrote before with `lists`, keeps the person's, and sets `options` on
// RoboRepo's plugin entry. Text RoboRepo cannot rewrite faithfully is returned as it is, after `warn`.
export function renderOpencodeRules(text, lists, options, { warn = (message) => console.error(message) } = {}) {
  const { value, refusal } = readOpencodeConfig(text);
  if (refusal) {
    warn(refusalMessage(refusal));
    return text;
  }
  const config = { ...value };
  // An entry without a record is from before RoboRepo kept one: its rules that match are RoboRepo's.
  const recorded = renderedRules(config);
  const record = recorded.length || roborepoPluginIndex(config) === -1 ? recorded : recordRules(lists);
  for (const list of RULE_LISTS) config[list] = combineRules(list, lists[list], personRules(config, list, record));
  config.plugins = Array.isArray(config.plugins) ? [...config.plugins] : [];
  let index = roborepoPluginIndex(config);
  if (index === -1) index = config.plugins.push({ package: ROBOREPO_PLUGIN_PACKAGE }) - 1;
  const entry = config.plugins[index];
  config.plugins[index] = { ...entry, options: { ...(entry.options ?? {}), ...options, renderedRules: recordRules(lists) } };
  return render(config);
}

// The config without RoboRepo's plugin entry and the rules it recorded there.
export function withoutRoborepoRules(value) {
  const index = roborepoPluginIndex(value);
  if (index === -1) return value;
  const config = { ...value, plugins: value.plugins.toSpliced(index, 1) };
  const record = renderedRules(value);
  for (const list of RULE_LISTS) config[list] = personRules(value, list, record);
  for (const list of ["plugins", ...RULE_LISTS]) if (!config[list].length) delete config[list];
  return config;
}

// Git reads exactly GIT_CONFIG_COUNT of the GIT_CONFIG_KEY_n / GIT_CONFIG_VALUE_n pairs.
function reconcileGitConfigCount(env) {
  let count = 0;
  while (typeof env[`GIT_CONFIG_KEY_${count}`] === "string" && typeof env[`GIT_CONFIG_VALUE_${count}`] === "string") count += 1;
  if (count === 0 && env.GIT_CONFIG_COUNT === undefined) return;
  env.GIT_CONFIG_COUNT = String(count);
}

// The baseline merged into the person's file: their keys win, RoboRepo's rules join theirs, and its
// plugin entry's environment gains any baseline variable it lacks. Returns the local text
// unchanged, after a message on stderr, when it cannot be rewritten faithfully.
export function mergeOpencodeConfig(repoText, localText, { warn = (message) => console.error(message) } = {}) {
  const repo = readOpencodeConfig(repoText).value ?? {};
  const local = readOpencodeConfig(localText);
  if (local.refusal) {
    warn(refusalMessage(local.refusal));
    return localText;
  }
  const merged = { ...repo, ...local.value };
  // Once RoboRepo has rendered this file, its lists carry the person's settings, which the baseline
  // does not: keep them, and let the permission render that follows an update refresh them.
  const rendered = roborepoPluginIndex(local.value) !== -1;
  // Only rules taken from the baseline here are RoboRepo's: one it left out may be the person's own.
  const taken = {};
  for (const list of RULE_LISTS) {
    if (rendered && Array.isArray(local.value[list])) continue;
    if (repo[list] === undefined) continue;
    taken[list] = repo[list];
    merged[list] = combineRules(list, repo[list], personRules(local.value, list, []));
  }
  if (isPlainObject(repo.mcp) || isPlainObject(local.value.mcp)) {
    const servers = { ...(repo.mcp?.servers ?? {}), ...(local.value.mcp?.servers ?? {}) };
    merged.mcp = { ...(repo.mcp ?? {}), ...(local.value.mcp ?? {}), ...(Object.keys(servers).length ? { servers } : {}) };
  }
  const repoIndex = roborepoPluginIndex(repo);
  if (repoIndex !== -1) {
    const plugins = Array.isArray(local.value.plugins) ? [...local.value.plugins] : [];
    const localIndex = roborepoPluginIndex({ plugins });
    const base = repo.plugins[repoIndex];
    const existing = localIndex === -1 ? {} : plugins[localIndex];
    const env = { ...(base.options?.env ?? {}), ...roborepoPluginEnv({ plugins }) };
    reconcileGitConfigCount(env);
    const record = [...new Set([...renderedRules({ plugins }), ...recordRules(taken)])];
    const options = { ...(base.options ?? {}), ...(existing.options ?? {}), env, renderedRules: record };
    if (!record.length) delete options.renderedRules;
    const entry = { ...base, ...existing, options };
    if (localIndex === -1) plugins.push(entry);
    else plugins[localIndex] = entry;
    merged.plugins = plugins;
  }
  return render(merged);
}

// --- path edits (config-edit capability) -----------------------------------------------------

function parseForEdit(text) {
  const { value, refusal } = readOpencodeConfig(text);
  if (refusal) throw new Error(refusalMessage(refusal));
  return value;
}

function isAgentShellPath(keyPath) {
  return keyPath[0] === AGENT_SHELL_ENV_KEY && keyPath.length === 2;
}

function get(text, keyPath) {
  let node = parseForEdit(text);
  if (isAgentShellPath(keyPath)) {
    const env = roborepoPluginEnv(node);
    return Object.hasOwn(env, keyPath[1]) ? { found: true, value: env[keyPath[1]] } : { found: false, value: undefined };
  }
  for (const key of keyPath) {
    if (!isPlainObject(node) || !Object.hasOwn(node, key)) return { found: false, value: undefined };
    node = node[key];
  }
  return { found: true, value: node };
}

function set(text, keyPath, value) {
  const root = parseForEdit(text);
  if (isAgentShellPath(keyPath)) {
    if (!Array.isArray(root.plugins)) root.plugins = [];
    let index = roborepoPluginIndex(root);
    if (index === -1) {
      root.plugins.push({ package: ROBOREPO_PLUGIN_PACKAGE });
      index = root.plugins.length - 1;
    }
    const entry = root.plugins[index];
    entry.options = isPlainObject(entry.options) ? entry.options : {};
    entry.options.env = isPlainObject(entry.options.env) ? entry.options.env : {};
    entry.options.env[keyPath[1]] = value;
    return render(root);
  }
  let node = root;
  for (const key of keyPath.slice(0, -1)) {
    if (!Object.hasOwn(node, key)) node[key] = {};
    if (!isPlainObject(node[key])) throw new Error(`cannot set ${keyPath.join(".")}: ${key} is not an object`);
    node = node[key];
  }
  node[keyPath.at(-1)] = value;
  return render(root);
}

// Removes the key, then any parent object the removal left empty. RoboRepo's plugin entry itself
// is never removed this way: it loads the safeguards whatever packages are on.
function remove(text, keyPath) {
  const root = parseForEdit(text);
  if (isAgentShellPath(keyPath)) {
    const index = roborepoPluginIndex(root);
    const env = index === -1 ? null : root.plugins[index].options?.env;
    if (!isPlainObject(env) || !Object.hasOwn(env, keyPath[1])) return text;
    delete env[keyPath[1]];
    if (Object.keys(env).length === 0) delete root.plugins[index].options.env;
    if (Object.keys(root.plugins[index].options).length === 0) delete root.plugins[index].options;
    return render(root);
  }
  const chain = [root];
  for (const key of keyPath.slice(0, -1)) {
    const next = chain.at(-1)[key];
    if (!isPlainObject(next)) return text;
    chain.push(next);
  }
  const parent = chain.at(-1);
  if (!Object.hasOwn(parent, keyPath.at(-1))) return text;
  delete parent[keyPath.at(-1)];
  for (let depth = chain.length - 1; depth > 0; depth -= 1) {
    if (Object.keys(chain[depth]).length > 0) break;
    delete chain[depth - 1][keyPath[depth - 1]];
  }
  return render(root);
}

export const opencodeConfigEdit = Object.freeze({ get, set, delete: remove });

// --- MCP servers (mcp.servers.<name>) --------------------------------------------------------

function isHttpUrl(value) {
  return /^https?:\/\//i.test(value);
}

export function opencodeMcpServer(spec) {
  return isHttpUrl(spec.commandOrUrl)
    ? { type: "remote", url: spec.commandOrUrl }
    : { type: "local", command: [spec.commandOrUrl, ...(spec.args ?? [])] };
}

export function listOpencodeMcpServers(text) {
  const { value } = readOpencodeConfig(text);
  return Object.keys(value?.mcp?.servers ?? {});
}

export function addOpencodeMcpServer(text, spec) {
  if (listOpencodeMcpServers(text).includes(spec.name)) return { changed: false, content: text };
  return { changed: true, content: set(text, ["mcp", "servers", spec.name], opencodeMcpServer(spec)) };
}

export function removeOpencodeMcpServer(text, name) {
  if (!listOpencodeMcpServers(text).includes(name)) return { changed: false, content: text };
  return { changed: true, content: remove(text, ["mcp", "servers", name]) };
}
