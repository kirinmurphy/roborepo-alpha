// The safeguard floor: tightens a harness's resolved permission rows wherever that harness lacks a
// safeguard a row's setting relies on. It only ever moves a row toward `ask` or `deny`, never looser.
//
// RoboRepo's safeguards (the push guard, the write-scope check, the OS sandbox, the agent-shell
// environment) are what make some loose defaults safe: `git push` can skip its prompt because the
// push guard verifies the destination, and `rm` can run without one because the sandbox bounds it.
// A harness without the safeguard gets the strict setting instead. The facts come from the provider
// itself (its optional `safeguards.describe(rows)` adapter and its `agentShell` group), so this file
// never names a harness.
//
// Pure: no I/O and no registry import, so the renderers in permissions-render.mjs can call it.

const RANK = { allow: 0, ask: 1, deny: 2 };

// What a provider enforces for these resolved rows:
//   push / writeScope    "shell-hook", "bridge", or null: how the push guard and write-scope check run
//   nativeWriteBoundary  the harness enforces repo-write-boundary through its own outside-workspace rule
//   staticAsk            the harness's static rules can express `ask`
//   osSandbox            the harness renders an enabled OS sandbox for these rows
//   agentShell           the harness gives its agent shells RoboRepo's environment (git backstop, bot)
//   notes                { [behaviorId]: sentence }: how the harness renders a row differently, shown
//                        on the row without changing its bucket
// A provider without a `safeguards` group enforces none of them and is treated as unable to ask.
export function safeguardFacts(provider, rows) {
  const described = provider?.adapters?.safeguards?.describe?.(rows) ?? {};
  const mechanism = (value) => (value === "shell-hook" || value === "bridge" ? value : null);
  return {
    push: mechanism(described.push),
    writeScope: mechanism(described.writeScope),
    nativeWriteBoundary: described.nativeWriteBoundary === true,
    staticAsk: described.staticAsk === true,
    osSandbox: described.osSandbox === true,
    agentShell: typeof provider?.adapters?.agentShell === "object" && provider.adapters.agentShell !== null,
    notes: described.notes && typeof described.notes === "object" ? described.notes : {},
  };
}

// The rows with the floor applied. `unlifted(row)` is the row's bucket before any agent-identity lift
// (the person's override, else the manifest default). Each row the floor touches gets
// `safeguardNote`, one sentence naming the harness and what it lacks, and `floorFrom`, the bucket it
// had before; a row only noted keeps its bucket.
export function applySafeguardFloor(rows, facts, { harness, unlifted }) {
  // A rendered `ask` where the harness's static rules cannot ask would run without a prompt.
  const askOrDeny = facts.staticAsk ? "ask" : "deny";
  const shellHookPush = facts.push === "shell-hook";
  // A bridge runs inside the harness process, which may fail to load it, so it never lifts a rule.
  const noPushGuard = facts.push === "bridge"
    ? "its push guard runs only as a plugin, which the harness may fail to load"
    : "it runs no push guard";
  const noAgentShell = "its agent shells get no RoboRepo environment, so git skips the pre-push check and gh acts as your own account";
  const noSandbox = "it has no OS sandbox, so nothing bounds shell commands that delete or write outside the repo";

  const pushGap = !shellHookPush ? noPushGuard : noAgentShell;
  return rows.map((row) => {
    const reasons = [];
    let bucket = row.bucket;
    let askDecidedByHook = row.askDecidedByHook;
    // Raise the bucket to the strictest of itself and `floors`, giving `reason` when it rises.
    const atLeast = (floors, reason) => {
      const strictest = floors.reduce((a, b) => (RANK[b] > RANK[a] ? b : a), bucket);
      if (strictest !== bucket) {
        bucket = strictest;
        reasons.push(reason);
      }
    };

    switch (row.id) {
      case "push-code":
        if (!shellHookPush || !facts.agentShell) {
          // No identity lift applies, and no hook decides the ask: the ask renders as a real static
          // rule, so a harness that fails to load a bridge still prompts.
          atLeast([unlifted(row), askOrDeny], pushGap);
          if (row.askDecidedByHook && bucket === "ask" && !reasons.length) reasons.push(pushGap);
          askDecidedByHook = false;
        }
        break;
      case "merge-pull-requests":
      case "rewrite-history":
        if (!shellHookPush) atLeast([askOrDeny], noPushGuard);
        break;
      case "post-to-github":
      case "read-and-reply-on-github":
        // Without the guard nothing screens gh merges and API writes; without the environment gh
        // runs as the person's account. Either way the identity lift does not apply.
        if (!shellHookPush || !facts.agentShell) {
          atLeast([unlifted(row)], pushGap);
          // The restored default may be ask, which a harness that cannot ask would run unprompted.
          if (bucket === "ask") atLeast([askOrDeny], pushGap);
        }
        break;
      case "delete-files":
        // Hooks read only the command text, so they cannot bound every shell delete (one inside a
        // script, say), whatever write-scope check runs; only a sandbox bounds it.
        // A row already strict still gets the note: nothing bounds shell writes outside the repo.
        if (!facts.osSandbox) {
          atLeast([askOrDeny], noSandbox);
          if (!reasons.length) reasons.push(noSandbox);
        }
        break;
      case "repo-write-boundary":
        // No bucket can bound shell writes; say so where nothing else does.
        if (!facts.osSandbox && facts.writeScope !== "shell-hook" && !facts.nativeWriteBoundary) {
          reasons.push("it has no OS sandbox, no write-scope hook, and no outside-workspace rule, so writes outside the repo are unbounded");
        }
        break;
      default:
        break;
    }
    const note = facts.notes?.[row.id];
    if (typeof note === "string" && note) reasons.push(note);

    if (!reasons.length && bucket === row.bucket && askDecidedByHook === row.askDecidedByHook) return row;
    const changed = bucket !== row.bucket;
    return {
      ...row,
      bucket,
      askDecidedByHook,
      ...(changed ? { floorFrom: row.bucket } : {}),
      ...(reasons.length
        ? { safeguardNote: `${harness}: ${changed ? `at least ${bucket}, because ` : ""}${reasons.join("; ")}.` }
        : {}),
    };
  });
}

// Why a provider cannot carry RoboRepo's default rows: repo-write-boundary needs an OS sandbox, a
// write-scope check run as a shell hook, or the harness's own outside-workspace rule. A bridge alone
// does not count, because the harness may fail to load it. Returns an error message, or null.
export function safeguardCoverageError(provider, defaultRows) {
  const facts = safeguardFacts(provider, defaultRows);
  if (facts.osSandbox || facts.writeScope === "shell-hook" || facts.nativeWriteBoundary) return null;
  return `harness provider "${provider.id}" cannot enforce repo-write-boundary: it reports no OS sandbox, no shell-hook write-scope check, and no outside-workspace rule`;
}
