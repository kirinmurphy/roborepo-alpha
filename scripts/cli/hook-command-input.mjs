// Input helpers for `roborepo` commands a harness hook runs: the `--harness <id>` argument and the
// hook input on standard input. Both return empty values rather than throw, because a hook command
// must never fail the harness action it rides on.
import fs from "node:fs";

export function harnessArg(args) {
  const index = args.indexOf("--harness");
  if (index !== -1) return args[index + 1] || null;
  const inline = args.find((arg) => arg.startsWith("--harness="));
  return inline ? inline.slice("--harness=".length) : null;
}

export function readHookStdin() {
  if (process.stdin.isTTY) return "";
  try {
    return fs.readFileSync(0, "utf8");
  } catch {
    return "";
  }
}
