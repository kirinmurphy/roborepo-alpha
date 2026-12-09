// Applies, removes, or checks the settings harnesses keep in a background service (the optional
// `hostService` provider adapter group), for the bash uninstall, withdraw, and doctor steps, which
// cannot import the registry themselves.
//
//   node harness-host-service.mjs install|remove [--dry-run] [<harness id>]
//   node harness-host-service.mjs supports <harness id>   exit 0 when that provider has the group
//   node harness-host-service.mjs check   prints "<ok|warn|fail><TAB><message>" per finding, for
//                                          each provider whose harness home exists

import fs from "node:fs";
import { listHarnessProviders } from "../harnesses/registry.mjs";
import { resolveHarnessPath } from "../harnesses/paths.mjs";
import { isMainModule } from "./roots.mjs";

export function hostServiceProviders(id = null) {
  return listHarnessProviders().filter((provider) => typeof provider.adapters.hostService?.install === "function" && (!id || provider.id === id));
}

export function runHostService(action, { dryRun = false, id = null, log = console.log } = {}) {
  for (const provider of hostServiceProviders(id)) {
    for (const line of provider.adapters.hostService[action]({ dryRun })) log(line);
  }
}

export function hostServiceFindings() {
  return hostServiceProviders()
    .filter((provider) => fs.existsSync(resolveHarnessPath(provider.manifest, "home")))
    .flatMap((provider) => provider.adapters.hostService.check());
}

if (isMainModule(import.meta.url)) {
  const args = process.argv.slice(2);
  const action = args[0];
  if (action === "check") {
    for (const finding of hostServiceFindings()) console.log(`${finding.level}\t${finding.message}`);
  } else if (action === "install" || action === "remove") {
    const dryRun = args.includes("--dry-run");
    const id = args.slice(1).find((arg) => !arg.startsWith("--")) ?? null;
    runHostService(action, { dryRun, id });
  } else if (action === "supports") {
    process.exit(hostServiceProviders(args[1]).length ? 0 : 1);
  } else {
    console.error("usage: harness-host-service.mjs install|remove [--dry-run] [<harness id>] | supports <harness id> | check");
    process.exit(2);
  }
}
