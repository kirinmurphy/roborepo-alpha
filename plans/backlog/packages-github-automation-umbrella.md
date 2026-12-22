---
id: po1060d1
next_action: Decide whether the always-on delivery rule moves into the new GitHub Automation package (Open questions), then run /plan-promote on this plan.
blocked_by: []
depends_on: []
related: [f0jwe76j, 4s526aq4, evs5p3qa]
reviewed_commit:
worktree:
---

# One Switch Turns GitHub Automation On or Off

## Summary

RoboRepo's pull request workflow is spread across one always-on rule and four optional packages that
sit in two different portal categories. A user who wants "agents open and finish pull requests for
me" has to find and enable each piece, and cannot turn the biggest piece off at all.

This plan adds one umbrella package, **GitHub Automation**, that `requires` the pull request pieces.
Its switch lives on the Settings page, next to the agent's GitHub bot account, because it configures
how RoboRepo works with GitHub, not what an agent knows. The pieces stop being choices of their own.
Whether the always-on delivery rule also moves into it is an open question.

## Goals

- One switch on the Settings page, and one `roborepo package enable` target, answers "Do you want
  GitHub automation?".
- `pr-followup` and `quick-change-close` stop being selectable at all. Nobody picks them by name:
  `pr-followup` runs when its hook or the delivery rule calls for it, and `/quick-change-close` is a
  command the user types after a merge. Both come with the umbrella.
- The Agents page no longer shows any GitHub piece as a toggle.
- Users who already enabled some pieces end up with the same behavior after the update, now held by
  the umbrella, so turning the umbrella off really turns the pieces off.
- The umbrella needs no change to the package config schema.

## Non-goals

- A conditional default such as "on when Git or GitHub is linked". See "Constraints".
- Folding the GitHub bot account setup (`roborepo git github setup`) into the umbrella's enable step.
- Supporting a Git host other than GitHub. The forge registry already models providers; this plan
  touches only the GitHub pieces.
- Changing what any piece does once it is on.

## Terms

| Term | Meaning |
| --- | --- |
| Package | A folder under `globals/packages/<id>/` with a `package.config.json`, which the user turns on or off |
| Root | A package the user selected, recorded in `enabled-packages.json` under `packages` |
| Dependency | A package on only because a root `requires` it; it turns off with the last root that needs it |
| Umbrella package | A package with little or nothing of its own that turns others on through `requires` |
| Follow CI | The delivery rule's section that has the agent wait for CI after each push and fix failures |
| Delivery rule | `globals/system/rules/shared/09-deliver-finished-work.md`: worktree, pull request, Follow CI, review comments. Rendered into every harness's rules, with no switch |

## Current state

The pieces of the pull request lifecycle today:

| Piece | Kind | Category | Default | What it does |
| --- | --- | --- | --- | --- |
| Delivery rule | System rule, `shared/` | none | always on | Agents open a worktree, push, open a pull request, run `roborepo delivery ci --wait`, request review |
| `github-agent-identity` | Package, switched from Settings | `integrations` | `defaultEnabled: false` | Agents push and reply as a separate GitHub bot account; needs `roborepo git github setup` |
| `pr-followup` | Package | `skills-dev-lifecycle` | off | Skill plus a `UserPromptSubmit` hook (`roborepo delivery follow-up --harness <id>`) for claude, codex and opencode |
| `quick-change-close` | Package | `skills-dev-lifecycle` | off | `/quick-change-close` after a quick change merges; `requires` `merged-pr-wrapup` |
| `merged-pr-wrapup` | Package | `skills-dev-lifecycle` | dependency only | `selectable: false`, `presentation.visibility: "dependency"`; also required by `plan-suite` |

```mermaid
flowchart LR
  rule["Delivery rule (always on)"] -->|"loads when the session lists it"| prf[pr-followup]
  prf --> hook["UserPromptSubmit hook"]
  qcc[quick-change-close] -->|requires| mpw[merged-pr-wrapup]
  ps[plan-suite] -->|requires| mpw
  gai[github-agent-identity] -.->|"bot pushes and replies"| rule
```

Settings already owns two package switches. `portal/settings/index.html` has a Token Activity
Tracking section (the `telemetry` package) and an Agent Accounts section (each Git host's
`*-agent-identity` package, driven by `portal/settings/agent-identity.js`). The Agents page hides
both: `PACKAGES_CONTROLLED_ELSEWHERE` in `portal/config/app.js` drops them from its list, and the
terminal `roborepo config` view still lists them.

What the package system supports, checked in `scripts/cli/package-catalog.mjs` and
`scripts/cli/package-state.mjs`:

- `defaultEnabled` (boolean), `requires`, `recommends`, `selectable`, and `presentation` with
  `category`, `order` and `visibility` (`catalog`, `dependency`, `hidden`).
- A package with `selectable: false` must use `visibility` `dependency` or `hidden`, and cannot be
  `defaultEnabled`.
- A dependency stays on while any selected root requires it, even if the user deselected it directly.
- A package that later becomes `selectable: false` stays a recorded root if the user had enabled it;
  `roborepo package disable` is the only way to remove it (`scripts/cli/packages.mjs`, the comment
  above the non-selectable disable check).
- The forge provider manifest names the identity package by id:
  `modules/forge/providers/github/provider.json` has `agent.packageId: "github-agent-identity"`, and
  `scripts/cli/agent-identity-package.mjs` reads it to decide whether agent shells act as the bot.
- The delivery rule is referenced by `06-branch-safety.md` (Deliver Finished Work, Follow CI), by
  the `background-wake` capability rule (`50-wait-in-background.md`), by `plan-suite/rules.md`
  ("Proceed on the Deliver Finished Work path"), by the `pr-followup` skill, and asserted to render
  for every rules-capable harness by `scripts/test/agent-workflow-rules-check.mjs`.

## Constraints

**No conditional default exists.** `defaultEnabled` is a plain boolean, and the only rule folder
keyed by something other than harness is `globals/system/rules/capabilities/`, keyed by harness
ability (`background-wake` is the only one). Nothing can say "on when this repo has a GitHub remote"
or "on when the bot account is set up". Package state is per machine, not per repo, so such a
condition would also have to decide what "linked" means across every repo the user works in.

Adding one is out of scope: it is a schema change with its own design questions. The umbrella works
with a plain default. If later work wants the condition, the umbrella is the one place it would go.

## Proposed design

Option 1, chosen as the starting shape. A new package `globals/packages/github-automation/`:

```json
{
  "schemaVersion": 1,
  "id": "github-automation",
  "label": "GitHub Automation",
  "description": "Agents finish their own pull requests on GitHub: follow up on CI and review comments at your next message, and clean up after a quick change merges. Agents never merge.",
  "lifecycle": "optional",
  "presentation": { "category": "integrations", "order": 5 },
  "requires": ["pr-followup", "quick-change-close"],
  "recommends": ["github-agent-identity"],
  "resources": []
}
```

The absorbed pieces become dependency-only, using fields that already exist:

| Package | Change |
| --- | --- |
| `pr-followup` | `selectable: false`, `presentation.visibility: "dependency"` |
| `quick-change-close` | `selectable: false`, `presentation.visibility: "dependency"` |
| `merged-pr-wrapup` | No change; it stays a dependency of `quick-change-close` and `plan-suite` |
| `github-agent-identity` | No change; it stays a visible, separately selectable package, recommended by the umbrella |

The catalog loader accepts an empty `resources` array (`normalizeResources` only requires an
array). Whether apply, the portal and the package checks handle a package with no resources of its
own is not verified; if one does not, the umbrella carries one short rule line instead.

### Why the agent identity stays a sub-option

`github-agent-identity` is recommended, not required:

- It needs the user's own bot account and token from `roborepo git github setup`. Requiring it would
  route every agent push through a bot that may not exist yet.
- The forge provider manifest and `agent-identity-package.mjs` key on its id, so it keeps its own
  package and its own switch either way.
- The other pieces work under the user's own GitHub login without it.

`recommends` already shows it as a suggestion when the umbrella is enabled.

### Migrating existing installs

A user may already have `pr-followup` or `quick-change-close` as an explicit root. Left alone, those
roots survive the change to `selectable: false`, so turning the umbrella off would leave them on.

The migration runs where `migrateBareIdPackageStateWithReport()` already runs, in
`scripts/cli/packages.mjs`, and on `roborepo update`:

```mermaid
flowchart TD
  start["Read enabled-packages.json"] --> q{"pr-followup or quick-change-close is a root?"}
  q -->|no| done["No change"]
  q -->|yes| off{"github-automation in disabled?"}
  off -->|yes| drop["Remove those roots; report them as off"]
  off -->|no| add["Add github-automation as a root; remove the piece roots; report the move"]
```

The move turns on the piece the user did not pick (for example, `quick-change-close` for a user who
enabled only `pr-followup`). That is the point of the umbrella, and the report says so in one line.
A piece listed under `disabled` is dropped from that list, since the user can no longer select it.

### Portal: Settings owns the switch

The switch follows the pattern Settings already uses for token tracking and the bot account:

| Page | Change |
| --- | --- |
| Settings | The Agent Accounts section becomes a **GitHub** section with two rows: **GitHub automation** (the umbrella's on/off) first, then the existing **Agent GitHub account** row |
| Agents | Add `github-automation` to `PACKAGES_CONTROLLED_ELSEWHERE`; with the two pieces dependency-only, no GitHub row remains |
| Terminal `roborepo config` | Still lists the umbrella, under Integrations |

The bot account row stays its own switch. It reads well under the automation row, since the bot is
the account the automation pushes as, but it works without the automation and the automation works
without it.

The category moves to `integrations`, where the terminal view lists the bot account too. The
`category` field is required, and no portal page shows the umbrella by category.

### Rule generation and hooks

Nothing changes in rule rendering under option 1. The `pr-followup` hook still installs for claude,
codex and opencode, now whenever the umbrella is on.

## Open questions

### Does the delivery rule move into the package? (option 2)

Moving `09-deliver-finished-work.md` into `github-automation` would make "off" mean "agents commit
locally and never push or open pull requests". Recommendation: decide before promotion, and if yes,
do it as a second plan after option 1 lands, because it changes every install.

| | Option 1 only | Option 1, then option 2 |
| --- | --- | --- |
| What "off" means | Agents still open pull requests; no follow-up hook, no post-merge command | Agents commit locally and stop |
| Existing installs | Unchanged behavior | Every install loses the rule until the umbrella is on, unless the migration turns it on |
| Default | Umbrella off, as its pieces are today | Umbrella must be `defaultEnabled: true` to keep today's behavior |
| Rules that reference it | No change | Needs a replacement shared rule for "off" (commit locally, push nothing), and edits to the references below |

References that option 2 must rewrite or make conditional:

- `06-branch-safety.md` grants a worktree "Delivering finished work (Deliver Finished Work)" and
  cites Follow CI.
- `capabilities/background-wake/50-wait-in-background.md` replaces Follow CI's in-turn wait. A
  package rule cannot be filtered by harness capability today, so this rule would need its own
  mechanism or stay in `capabilities/` and say it applies only when Follow CI is present.
- `plan-suite/rules.md` sends no-plan work "on the Deliver Finished Work path". `plan-execute` and
  `plan-close` open and follow pull requests; plan-suite would need to require the umbrella or carry
  its own delivery text.
- The `pr-followup` skill cites "the delivery rule's Follow CI section".
- `scripts/test/agent-workflow-rules-check.mjs` asserts the rule renders for every harness, and
  `scripts/test/plan-suite-skills-check.mjs` reads its review-request text.

### Should the umbrella be on by default?

Recommendation: off. Its pieces are off by default now, and turning it on adds a hook that runs on
every message in three harnesses. If option 2 is chosen, this flips to on.

## Rejected alternative

**Option 3, portal grouping only.** Move `github-agent-identity` into `skills-dev-lifecycle`, or add
a `github` category in `manifests/inventory/package-categories.json`, and leave each package
separately selectable. It is the smallest change, but it keeps four switches and the always-on rule,
so it does not answer "one switch". It stays the fallback if the migration proves unsafe.

## Implementation plan

- [ ] Add `globals/packages/github-automation/package.config.json` as above, and confirm apply and
      the portal handle a package with no resources of its own (or give it one rule line)
- [ ] Set `selectable: false` and `presentation.visibility: "dependency"` on `pr-followup` and
      `quick-change-close`
- [ ] Add the registry migration beside the bare-id migration, run from enable, disable, reconcile
      and `roborepo update`, with a one-line report per moved root
- [ ] Add the GitHub automation row to Settings: rename the Agent Accounts section to GitHub, put
      the umbrella's switch first, keep the bot account row below it
- [ ] Add `github-automation` to `PACKAGES_CONTROLLED_ELSEWHERE` in `portal/config/app.js`
- [ ] Update `pr-followup` and `quick-change-close` descriptions where they read as standalone choices
- [ ] Update the docs listed under Documentation impact
- [ ] If option 2 is chosen: write it as a separate plan that depends on this one

## Validation

- A new check (beside `scripts/test/package-default-enabled-check.mjs`) runs the migration on a
  temporary home: a registry with `pr-followup` as a root becomes one with `github-automation` as a
  root and no `pr-followup` root; with `github-automation` under `disabled`, the piece roots are
  removed and nothing is added.
- The same check: enabling `github-automation` makes `pr-followup`, `quick-change-close` and
  `merged-pr-wrapup` effective; disabling it leaves `merged-pr-wrapup` on while `plan-suite` is on.
- `roborepo package enable pr-followup` refuses with the not-selectable message naming the umbrella.
- `node scripts/test/package-catalog-check.mjs` passes with the new package.
- Browser check through `roborepo browser`: Settings shows the GitHub section with the automation
  row above the bot account row, and its switch turns the umbrella on and off; the Agents page shows
  no GitHub Automation, PR Follow-up or Quick Change Close row.

## Risks

- Users who had only `pr-followup` on gain `quick-change-close` after the update. Mitigation: the
  migration report names it.
- Third-party or Local packages that `requires` `pr-followup` keep working (dependencies resolve by
  id), but their users can no longer turn `pr-followup` on alone. None are known.

## Documentation impact

| Doc | Expected update |
| --- | --- |
| `README.md` | Package list names GitHub Automation instead of the pieces |
| `docs/user/reference/config-control-panel.md` | PR Follow-up's entry points to GitHub Automation in Settings |
| `docs/user/guides/setup-and-daily-use.md`, `docs/user/reference/repositories.md` | Agent Accounts in Settings is now the GitHub section |
| `docs/user/reference/roborepo-skills.md` | `pr-followup` and `/quick-change-close` come with GitHub Automation |
| `docs/user/guides/setup-and-daily-use.md` | Enabling pull request automation is one switch in Settings |
| `docs/internal/rules-parity-and-layering.md` | "when the `pr-followup` package is on" becomes the umbrella |
| `docs/user/reference/claude-hooks.md`, `docs/user/reference/codex-hooks.md` | The follow-up hook installs with GitHub Automation |

## Decision Log

- Chose option 1 as the starting shape: one umbrella package with `requires`, using existing
  `selectable` and `visibility` fields, no schema change.
- `github-agent-identity` stays a separate package recommended by the umbrella, because it needs the
  user's bot setup and the forge provider manifest keys on its id.
- Namespace `packages`: the work changes package definitions, enable state and the catalog, not Git
  behavior.
- A conditional default is out of scope; see Constraints.
- The switch lives on Settings, not the Agents page: the user judged that GitHub automation is
  configuration beyond agent config, and Settings already owns the telemetry and bot account
  switches the same way.
- `pr-followup` and `quick-change-close` become dependency-only: the user never selects
  `pr-followup` by name and saw no case for choosing it alone.
