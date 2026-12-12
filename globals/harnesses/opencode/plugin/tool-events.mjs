// OpenCode's tool calls in the names Claude's hooks use, which RoboRepo's command hooks and telemetry
// read. Shared by the plugin (live calls) and the provider's session reader (calls in opencode.db).

const CLAUDE_NAMES = {
  shell: 'Bash',
  edit: 'Edit',
  write: 'Write',
  patch: 'MultiEdit',
  read: 'Read',
  grep: 'Grep',
  glob: 'Glob',
  webfetch: 'WebFetch',
  websearch: 'WebSearch',
}
const FILE_TOOLS = new Set(['edit', 'write', 'read'])

// OpenCode names an MCP tool `<server>_<tool>`, which only the list of configured servers can split.
export function claudeToolName(tool, mcpServers = []) {
  if (typeof tool !== 'string') return tool
  const server = mcpServers
    .map((name) => name.replace(/[^a-zA-Z0-9_-]/g, '_'))
    .filter((name) => tool.startsWith(`${name}_`))
    .sort((a, b) => b.length - a.length)[0]
  if (server) return `mcp__${server}__${tool.slice(server.length + 1)}`
  return Object.hasOwn(CLAUDE_NAMES, tool) ? CLAUDE_NAMES[tool] : tool
}

// The input a Claude command hook gets for an OpenCode `tool.execute` event.
export function claudeToolEvent(event, { cwd, mcpServers } = {}) {
  const input = event?.input ?? {}
  return {
    session_id: event?.sessionID,
    cwd,
    tool_name: claudeToolName(event?.tool, mcpServers),
    tool_input: FILE_TOOLS.has(event?.tool) && typeof input.path === 'string' ? { ...input, file_path: input.path } : input,
    tool_use_id: event?.id,
  }
}
