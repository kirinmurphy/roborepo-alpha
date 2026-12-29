#!/usr/bin/env node
// Explicit native verification, intentionally excluded from deterministic CI groups. The Codex
// approval hook decides a guarded command's scope from two folders: the folder the command runs in
// (the hook input's `cwd`) and the session's folder (the hook process's own working directory). This
// runs real Codex against a local stand-in for the model, in a throwaway Codex home, and asks for one
// escalated command in another folder than the session's, so a Codex change to either folder fails
// here. Unavailable runtimes exit 2.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { getHarnessProvider } from "../harnesses/registry.mjs";
import { selectedHarnessExecutable } from "../harnesses/discovery.mjs";

const provider = getHarnessProvider("codex");
const executable = selectedHarnessExecutable(provider.manifest);
const version = executable ? spawnSync(executable, ["--version"], { encoding: "utf8" }).stdout.trim() : null;
const coverage = { platform: process.platform, executable, version, surface: "PermissionRequest and PreToolUse hook input cwd and hook process folder for an escalated command" };
const unavailable = (reason) => {
  console.error(JSON.stringify({ ...coverage, status: "unavailable", reason }, null, 2));
  process.exit(2);
};
if (!executable || process.platform !== "darwin") unavailable(!executable ? "Codex binary missing" : "platform not verified");

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "codex-hook-folders-")));
const server = http.createServer();
try {
  const codexHome = path.join(root, "codex-home");
  const session = path.join(root, "session-repo");
  const target = path.join(root, "target-folder");
  fs.mkdirSync(codexHome);
  fs.mkdirSync(target);
  spawnSync("git", ["init", "-q", session]);
  const log = path.join(root, "hook.log");
  fs.writeFileSync(log, "");
  fs.writeFileSync(path.join(root, "hook.mjs"), `import fs from "node:fs";
const input = JSON.parse(fs.readFileSync(0, "utf8"));
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ event: input.hook_event_name, cwd: input.cwd, hookFolder: process.cwd(), workdir: input.tool_input?.workdir }) + "\\n");
if (input.hook_event_name === "PermissionRequest") console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } } }));
`);

  // The stand-in model: the first turn asks for `pwd` in the target folder with escalation, the
  // second ends the turn. Records the command's output.
  let commandOutput = null;
  let requests = 0;
  const usage = { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 };
  const sse = (res, events) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const event of events) res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    res.end();
  };
  server.on("request", (req, res) => {
    let body = "";
    req.on("data", (chunk) => { body += chunk; }).on("end", () => {
      if (!req.url.endsWith("/responses")) { res.writeHead(404); res.end("{}"); return; }
      requests += 1;
      const request = JSON.parse(body);
      const outputs = (request.input || []).filter((item) => /call_output$/.test(item.type));
      if (outputs.length) {
        commandOutput = JSON.stringify(outputs.at(-1).output);
        sse(res, [
          { type: "response.created", response: { id: "r2" } },
          { type: "response.output_item.done", item: { type: "message", role: "assistant", id: "m1", content: [{ type: "output_text", text: "done" }] } },
          { type: "response.completed", response: { id: "r2", usage } },
        ]);
        return;
      }
      const names = (request.tools || []).map((tool) => tool.name || tool.type);
      const name = ["exec_command", "shell_command", "shell"].find((item) => names.includes(item)) || "exec_command";
      const args = { ...(name === "exec_command" ? { cmd: "pwd" } : { command: "pwd" }), workdir: target, sandbox_permissions: "require_escalated", justification: "folder probe" };
      sse(res, [
        { type: "response.created", response: { id: "r1" } },
        { type: "response.output_item.done", item: { type: "function_call", id: "f1", call_id: "c1", name, arguments: JSON.stringify(args) } },
        { type: "response.completed", response: { id: "r1", usage } },
      ]);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  fs.writeFileSync(path.join(codexHome, "config.toml"), [
    'model = "stand-in"', 'model_provider = "stand-in"', 'approval_policy = "on-request"', 'sandbox_mode = "workspace-write"',
    "", "[model_providers.stand-in]", 'name = "stand-in"', `base_url = "http://127.0.0.1:${port}/v1"`, 'wire_api = "responses"',
    "", `[projects.${JSON.stringify(session)}]`, 'trust_level = "trusted"', "",
  ].join("\n"));
  const entry = [{ matcher: "", hooks: [{ type: "command", command: `${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(root, "hook.mjs"))}` }] }];
  fs.writeFileSync(path.join(codexHome, "hooks.json"), JSON.stringify({ hooks: { PermissionRequest: entry, PreToolUse: entry } }));

  const env = { ...process.env, CODEX_HOME: codexHome };
  delete env.CODEX_THREAD_ID;
  const run = await new Promise((resolve) => {
    const child = spawn(executable, ["exec", "--dangerously-bypass-hook-trust", "--skip-git-repo-check", "-C", session, "probe"], { env, stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.stdout.resume();
    const timer = setTimeout(() => child.kill("SIGKILL"), 90000);
    child.on("close", (status) => { clearTimeout(timer); resolve({ status, stderr }); });
  });
  if (!requests) unavailable(`Codex made no model request: ${run.stderr.trim().split("\n").slice(-3).join(" ")}`);

  const events = fs.readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
  const permission = events.find((item) => item.event === "PermissionRequest");
  assert.ok(permission, `Codex asked the hook to approve the escalated command\n${run.stderr}`);
  assert.equal(fs.realpathSync(permission.cwd), target, "the hook input's cwd is the folder the command runs in");
  assert.equal(fs.realpathSync(permission.hookFolder), session, "the hook process runs in the session's folder");
  const pre = events.find((item) => item.event === "PreToolUse");
  if (pre) assert.equal(fs.realpathSync(pre.cwd), target, "PreToolUse gets the same command folder");
  assert.match(commandOutput ?? "", new RegExp(target.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), "the approved command ran in the target folder");
  console.log(JSON.stringify({ ...coverage, status: "passed", events }, null, 2));
} finally {
  server.close();
  fs.rmSync(root, { recursive: true, force: true });
}
