// Opens the operating system's own folder window for the portal's folder picker, and returns the
// full path the person chose. A browser never hands a page a folder's path, so the portal server
// runs the dialog itself: AppleScript `choose folder` on macOS, zenity or kdialog on Linux, and a
// Windows Forms folder dialog through PowerShell on Windows.
//
// The window opens on the machine the portal runs on. Over SSH, or on Linux with no display, there
// is no screen to show it on, so the dialog reports itself unavailable and the page keeps only its
// in-page picker. Every command gets its arguments as an argv list or environment values, never
// through a shell, so a folder name can't change what runs.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

// Long enough to browse a deep tree; short enough that a forgotten window doesn't hold the request.
export const DIALOG_TIMEOUT_MS = 10 * 60 * 1000;
const PROMPT = "Choose a folder";

// AppleScript `activate` brings osascript's own window forward without sending Apple Events to
// another app, so no Automation permission is asked for. Cancel is error -128: an empty result.
const MAC_SCRIPT = [
  "on run argv",
  "activate",
  "try",
  "set chosen to choose folder with prompt (item 2 of argv) default location (POSIX file (item 1 of argv))",
  "on error number -128",
  'return ""',
  "end try",
  "return POSIX path of chosen",
  "end run",
];

// A hidden topmost owner keeps the dialog in front of the browser. Values arrive through the
// environment, so nothing is spliced into the script text.
const WINDOWS_SCRIPT = [
  "[Console]::OutputEncoding = [Text.Encoding]::UTF8",
  "Add-Type -AssemblyName System.Windows.Forms",
  "$owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false }",
  "$dialog = New-Object System.Windows.Forms.FolderBrowserDialog",
  "$dialog.Description = $env:ROBOREPO_DIALOG_PROMPT",
  "$dialog.SelectedPath = $env:ROBOREPO_DIALOG_START",
  "if ($dialog.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($dialog.SelectedPath) }",
  "$owner.Dispose()",
].join("\n");

// The first program on PATH with this name, or null. Node built-ins only, so it works on every OS.
export function findOnPath(name, env = process.env, platform = process.platform) {
  const dirs = String(env.PATH || env.Path || "").split(platform === "win32" ? ";" : ":").filter(Boolean);
  const exts = platform === "win32" ? ["", ...String(env.PATHEXT || ".EXE").split(";")] : [""];
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, name + ext);
      try {
        if (fs.statSync(candidate).isFile()) return candidate;
      } catch {
        // Not here; keep looking.
      }
    }
  }
  return null;
}

// Which dialog this machine can show, as { available, command, args, env } or
// { available: false, reason }. `start` is the folder the window opens in. ROBOREPO_FOLDER_WINDOW=off
// turns the window off, for a portal that must not put windows on the screen (the portal UI suite).
export function nativeDialogCommand({
  start, platform = process.platform, env = process.env, which = (name) => findOnPath(name, env, platform),
}) {
  if (env.ROBOREPO_FOLDER_WINDOW === "off") {
    return { available: false, reason: "Folder windows are turned off for this portal (ROBOREPO_FOLDER_WINDOW=off)." };
  }
  if (env.SSH_CONNECTION || env.SSH_TTY) {
    return { available: false, reason: "The portal is running over SSH, so a folder window would open on the other machine." };
  }
  if (platform === "darwin") {
    const osascript = which("osascript");
    if (!osascript) return { available: false, reason: "osascript isn't installed." };
    // Cancel exits 0 with no path; any nonzero exit is a real failure (a blocked script, say).
    return { available: true, command: osascript, args: [...MAC_SCRIPT.flatMap((line) => ["-e", line]), start, PROMPT], cancelCodes: [] };
  }
  if (platform === "win32") {
    const powershell = which("powershell") || which("pwsh");
    if (!powershell) return { available: false, reason: "PowerShell isn't installed." };
    return {
      available: true,
      command: powershell,
      args: ["-NoProfile", "-NonInteractive", "-STA", "-EncodedCommand", Buffer.from(WINDOWS_SCRIPT, "utf16le").toString("base64")],
      env: { ROBOREPO_DIALOG_START: start, ROBOREPO_DIALOG_PROMPT: PROMPT },
    };
  }
  if (!env.DISPLAY && !env.WAYLAND_DISPLAY) {
    return { available: false, reason: "There's no desktop display to show a folder window on." };
  }
  const zenity = which("zenity");
  if (zenity) {
    return { available: true, command: zenity, args: ["--file-selection", "--directory", `--title=${PROMPT}`, `--filename=${withTrailingSep(start)}`] };
  }
  const kdialog = which("kdialog");
  if (kdialog) return { available: true, command: kdialog, args: ["--getexistingdirectory", start, "--title", PROMPT] };
  return { available: false, reason: "Neither zenity nor kdialog is installed." };
}

// Runs the dialog. Resolves { status: "chosen", path }, { status: "cancelled" }, or
// { status: "failed", error }. An empty answer is a cancel; so is an exit code in `cancelCodes`
// (1 by default: zenity and kdialog exit 1 on cancel; the PowerShell script just prints nothing).
export function runNativeDialog(spec, { spawnProcess = spawn, timeoutMs = DIALOG_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    // Declared before the launch so a launch that throws can still finish() without a TDZ error.
    let timer;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    let child;
    try {
      child = spawnProcess(spec.command, spec.args, {
        env: { ...process.env, ...spec.env },
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: false,
      });
    } catch (error) {
      finish({ status: "failed", error: error.message });
      return;
    }
    timer = setTimeout(() => {
      child.kill();
      finish({ status: "failed", error: "The folder window was open too long and was closed." });
    }, timeoutMs);
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", (error) => finish({ status: "failed", error: error.message }));
    child.on("close", (code) => {
      const chosen = stdout.replace(/\r?\n$/, "");
      if (code === 0 && chosen) return finish({ status: "chosen", path: trimTrailingSep(chosen) });
      if (code === 0 || (spec.cancelCodes ?? [1]).includes(code)) return finish({ status: "cancelled" });
      finish({ status: "failed", error: stderr.trim() || `The folder window exited with code ${code}.` });
    });
  });
}

function withTrailingSep(folder) {
  return folder.endsWith(path.sep) ? folder : folder + path.sep;
}

// macOS answers "/Users/me/projects/"; the picker's paths have no trailing separator except a root.
function trimTrailingSep(folder) {
  const root = path.parse(folder).root;
  return folder.length > root.length ? folder.replace(/[\\/]+$/, "") : folder;
}
