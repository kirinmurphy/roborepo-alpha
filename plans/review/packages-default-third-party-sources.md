---
id: na5ghilt
next_action: Approved at 45d475a2 and merged to main as 9ff79918 (kirinmurphy/roborepo-alpha#148); run /plan-close on this plan to close it.
blocked_by: []
depends_on: []
related: ["4qzo8h0s", "jdsobwn"]
reviewed_commit: d3e0ce4c9c8a5f4b148fba4f5b895ee4b04afdd7
worktree: packages-suggested-sources
---

# Suggest Third-Party Skills Users Can Add in One Step

## Completion

Closed 2026-12-10. The Remote tab on the Agents page now has a Suggested Skills section, and `roborepo package source suggested` lists the same suggestions. Both come from a list shipped in `manifests/inventory/suggested-package-sources.json`, which starts with Cloudflare's security audit skill. Add runs the portal's existing add-repo flow. Merged as kirinmurphy/roborepo-alpha#148.

## Summary

RoboRepo can already add a public GitHub repo as a package source and install skills from it, but
a user has to know a good repo exists and find its URL first. Nothing in the app points them at
one.

This plan ships a short list of suggested repos from providers the maintainer trusts, and shows
them in a **Suggested Skills** section on the Remote tab of the portal's Agents page. One click on a
suggestion runs the add-repo flow the portal already has: it downloads the repo's latest commit,
installs the skill after the usual confirmation, and turns it on. Nothing is downloaded until the
user clicks. Turning installed skills on and off is unchanged. The first suggestion is Cloudflare's
security audit skill.

## Context

### Terms

| Term | Meaning |
| --- | --- |
| Package source | A place RoboRepo finds packages, recorded in `<stateRoot>/package-sources.json` |
| Git source | A package source backed by a public GitHub repo (`scripts/cli/package-source-git.mjs`). It follows the repo's default branch |
| Suggested source | New in this plan: a GitHub repo listed in a file shipped with RoboRepo, shown to the user as something they can add |
| Remote tab | The Agents page tab listing git sources and their packages; it is where the portal's add-repo button lives |
| Trusted catalog | `manifests/inventory/trusted-package-sources.json`: a shipped list of repos pinned to a reviewed commit that may skip install confirmation. It ships empty, and plan 4qzo8h0s deletes it |

### Current behavior

- `addSource` in `scripts/cli/package-service.mjs` fetches the repo's default-branch head before
  writing its record, so an unreachable repo leaves no state.
- In the portal, the Remote tab's add button (`onAdd` in `portal/config/app.js`) adds the repo
  through `POST /api/packages/sources`. When the repo yields exactly one package, it then calls
  `installAndTurnOn`, which reads the install preview, shows the confirmation dialog when the
  preview needs one, installs, and turns the package on. A repo with two or more packages lists
  them under **Available to Install**, where switching one on does the same.
- `roborepo package source trusted` (`scripts/cli/package-source-command.mjs`) prints each trusted
  catalog entry with either the source id it was added as or the `package source add` command to
  add it. The portal never shows the trusted catalog.
- No code suggests a repo to the user.

## Goals

- A tracked file lists suggested GitHub repos, each with a one-line description.
- The Remote tab shows every suggestion the user has not added, offline, with an Add button.
- Add downloads the latest commit, installs with the same confirmation as any other third-party
  install, and turns the skill on, by reusing the existing add-repo flow.
- The CLI lists the same suggestions and how to add each one.
- The maintainer adds a suggestion by editing one JSON file, and a check rejects a malformed entry.

## Non-goals

- Pinning a suggestion to a commit. Suggestions come from trusted providers and track their latest
  commit; the install confirmation, and the audit from plan 4qzo8h0s once it lands, show what is
  being installed.
- Downloading anything before the user clicks Add, during `roborepo init`, or during
  `roborepo update`.
- Hiding or dismissing a suggestion. A suggestion the user removed shows again, as a suggestion
  only; it is never re-added.
- Sources that are not GitHub repos.
- Changing System packages. The packages bundled under `globals/packages` stay bundled and
  unchanged.
- Hosting anything. The list ships inside the application and repos are fetched from GitHub.

## Proposed design

```mermaid
flowchart LR
  L["suggested-package-sources.json"] -->|"read offline by"| S["suggestedSources()"]
  S -->|"served by"| R["GET /api/packages/suggested"]
  S -->|"printed by"| C["package source suggested"]
  R -->|"rendered as"| P["Suggested Skills section, Remote tab"]
  P -->|"Add runs"| A["existing add-repo flow"]
  A -->|"one package: confirm, install, turn on"| D["installed and on"]
```

### The list

A new tracked file, `manifests/inventory/suggested-package-sources.json`:

```json
{
  "schemaVersion": 1,
  "entries": [
    {
      "repo": "https://github.com/cloudflare/security-audit-skill",
      "description": "Cloudflare's security audit skill: security questions, focused reviews, and full codebase audits."
    }
  ]
}
```

| Field | Required | Rule |
| --- | --- | --- |
| `repo` | Yes | A URL `normalizeGitUrl` accepts; unique in the file after normalizing |
| `description` | Yes | One line, non-empty, shown on the Remote tab and in the CLI |

The Cloudflare repo yields one package, `security-audit` (checked against a local listing of it at
commit `c1c8a8c`), so Add installs and turns it on in one step.

The source id comes from `normalizeGitUrl`'s `defaultId`, as for a repo the user adds by hand
(`cloudflare-security-audit-skill` here), so the file needs no id field.

### Reading it

`readSuggestedSources(file)` in `scripts/cli/package-source-git.mjs` parses and validates the file,
as `readTrustedCatalog` does today: a missing file is an empty list, and an invalid entry or a
repeated normalized URL throws naming the entry; two GitHub URLs that differ only in case count as a repeat. `suggestedSources()` in `scripts/cli/package-service.mjs` returns each entry with
`url`, `display`, `description`, and `addedAs`: the id of an existing git source whose stored `url`
names the same repo as the entry's normalized URL, or null. Stored URLs are normalized
(`https://github.com/<owner>/<repo>.git`), so a hand-added repo matches. GitHub ignores case in
owner and repo names, so GitHub URLs are compared without case (`sameGitRepo`); a `file://` URL
keeps its case.

### Showing it

| Surface | Shows |
| --- | --- |
| `GET /api/packages/suggested` (`scripts/cli/portal-routes-packages.mjs`) | `suggestedSources()` |
| `roborepo package source suggested [--json]` | Each suggestion: display name, description, and either `added as <id>` or the `roborepo package source add <repo>` command |
| Remote tab, Suggested Skills section | Each suggestion with `addedAs: null`: display name, description, and an **Add** button. Shown below the source cards, and on an empty Remote tab below the onboarding steps. Hidden when every suggestion is added |

The list is read from disk, so the section loads offline. A failed read shows the section's error
on its own and leaves the rest of the tab working. The section redraws whenever its own read
changes, so the error clears on the next poll once the list reads again.

### Adding one

The Add button runs the same code as the add-repo dialog's submit, with the suggestion's `repo` as
the location: move the body of `onAdd` after the dialog into `addRepo(location, id)`, called by
both. That keeps one path for the pending row, the one-package install-and-turn-on, the
confirmation dialog, and the status line. A suggestion with several packages lands its packages
under Available to Install, as any multi-package repo does.

A failed add (offline, repo gone, no packages) shows the existing error on the status line and
leaves the suggestion in place.

### Where the code goes

| Piece | Location |
| --- | --- |
| The list | `manifests/inventory/suggested-package-sources.json` |
| `readSuggestedSources` | `scripts/cli/package-source-git.mjs` |
| `suggestedSources` | `scripts/cli/package-service.mjs` |
| CLI subcommand | `suggested` case in `packageSourceCommand` (`scripts/cli/package-source-command.mjs`) and `manifests/platform/cli/command-definitions/package/source-suggested.command.json` |
| Route | `scripts/cli/portal-routes-packages.mjs`; client call in `portal/config/api.js` |
| Section and shared add | `portal/config/app.js` (`addRepo`, section rendering) and its templates |

### Interaction with the audit plan (4qzo8h0s)

That plan is in `ready/` and not landed. It deletes the trusted catalog, its reader, and
`package source trusted`, and makes every third-party install confirm after an audit. This plan
installs only through `installAndTurnOn`, so a suggested skill gets that audit and confirmation
with no extra work. Both plans edit `scripts/cli/package-source-command.mjs` (one removes the
`trusted` case, this one adds `suggested`), `scripts/cli/package-source-git.mjs`, and
`manifests/inventory/README.md`; whichever lands second resolves those small conflicts. This plan
must not build on `readTrustedCatalog` or `trustedCatalog`.

## Implementation plan

- [x] Add `manifests/inventory/suggested-package-sources.json` with the Cloudflare entry and
      `readSuggestedSources` with the field rules above.
- [x] Add `suggestedSources()` with `addedAs` matched on the normalized URL.
- [x] Add `roborepo package source suggested [--json]` and its command definition.
- [x] Add `GET /api/packages/suggested` and its client call.
- [x] Extract `addRepo(location, id)` from `onAdd`, and render the Suggested section with an Add
      button that calls it.
- [x] Add the checks under Validation.
- [x] Update the docs under Documentation impact.

## Not tested

- [x] The shipped Cloudflare suggestion still yields exactly one package, so Add installs and turns
      it on in one step — Verified by agent 2026-12-09 at da06856a:
      `ROBOREPO_STATE_ROOT=<scratch> roborepo package source add https://github.com/cloudflare/security-audit-skill`
      → `1 package(s) available: cloudflare-security-audit-skill/security-audit`.
- [x] The Suggested section's look on the real Agents page — Verified by agent 2026-12-09 at da06856a:
      `roborepo browser run` against the worktree portal with the list routed as not added → check
      passed; screenshot shows the section below the repo cards with the name, description, and Add.

## Validation

| Check | Asserts |
| --- | --- |
| `scripts/test/package-source-git-check.mjs`, new cases | The shipped list passes `readSuggestedSources` with no network. With a `file://` fixture list written into the test app root, as the trusted-catalog cases do: `suggestedSources()` reports `addedAs: null` before an add and the source id after; a source stored as `….git` matches an entry without `.git`; a source added in another case matches; a malformed entry, a repeated URL, and a case variant of a listed GitHub repo each throw naming the entry, while `file://` URLs keep their case |
| `scripts/test/portal-package-routes-check.mjs` | `GET /api/packages/suggested` returns the list |
| `scripts/test/cli-command-catalog-check.mjs` | The new command definition is valid |
| `npm run test:portal-ui -- package-sources` (`scripts/test/portal-ui/package-sources.spec.mjs`) | With `GET /api/packages/suggested` routed to a fixture list (`page.route`, as the spec already does for other package routes) and the add answered by a fixture or a routed failure: the Suggested section lists an unadded suggestion with its description; clicking Add shows the pending row and then the added package turned on; an added suggestion leaves the section; a failed add keeps the suggestion and shows the error; an unreadable list shows the section's error, which clears once the list reads again. No network |

Gate: the checks above, `scripts/test/test-cli.sh --quiet`, and `bash scripts/doctor.sh --quiet`.
CI runs the full gate.

## Risks

| Risk | Mitigation |
| --- | --- |
| A trusted provider pushes a harmful change | Suggestions are limited to providers the maintainer trusts; every install shows its confirmation, and the audit once 4qzo8h0s lands |
| A suggested repo is renamed, deleted, or restructured | Add fails with the existing error and installs nothing; the maintainer edits the list |
| A suggestion reads as an endorsement | The section is titled Suggested Skills, and the install confirmation is the same as for any repo |

## Open questions

None.

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/internal/package-sources.md` | Suggested sources: the list, `suggestedSources`, the route, and the shared add path |
| `docs/user/reference/roborepo-cli.md` | `roborepo package source suggested` |
| `docs/user/reference/config-control-panel.md` | The Suggested Skills section on the Remote tab |
| `manifests/inventory/README.md` | The list's fields and how to add a suggestion |

## Decision Log

- **2026-12-10: The section is titled Suggested Skills, with no description line.** Changed after
  validation (57064353): the title names what is offered, and the line "Each install is confirmed
  first" repeated what the install confirmation itself shows.
- **2026-12-10: GitHub repos match without case.** Changed after validation (a13303f0): GitHub
  ignores case in owner and repo names, so a repo added in another case counts as added, and the
  shipped list rejects two case variants of one repo. `file://` URLs keep their case.

- **2026-12-09: A suggestion's Add sends no id.** Alternatives: send the entry's `defaultId`, or
  none. None lets `addSource` derive the same `<owner>-<repo>` id the add dialog would, so there is
  one rule for the id; sending it would duplicate that rule in the client.
- **2026-12-09: A suggestion whose add is under way stays listed with Add disabled.** Alternatives:
  hide it while pending, or leave Add enabled. Hiding makes a failed add's suggestion disappear and
  come back; an enabled Add allows a second, refused add of the same repo.
- **2026-12-09: The list is read in its own request beside the package view.** Alternatives: fold
  it into `GET /api/packages/sources`, or a separate route. Separate keeps a bad list from failing
  the Remote tab, which the plan requires, and matches the route the plan names.
- **2026-12-09: Added a UI case for an unreadable list.** The plan promises the section shows its
  own error and leaves the tab working; the case asserts it with a routed 500.

- **2026-12-09: Suggest, don't download in advance.** Decided by the user. Replaces the earlier
  design that downloaded pinned default sources during `init` and `update`. Nothing is fetched for
  skills a user never wants, and the Agents page only lists as installed what is on disk.
- **2026-12-09: No commit pin; suggestions track the latest commit.** Decided by the user. A pin
  needs the maintainer to bump commits for every entry. Suggestions are limited to trusted
  providers, and every install is confirmed, with the audit once plan 4qzo8h0s lands.
- **2026-12-09: The CLI lists suggestions too.** Every package action has a CLI form, and the
  subcommand is a few lines over the same `suggestedSources()`; without it, a CLI-only user never
  learns a suggestion exists.
- **2026-12-09: Add reuses the portal's add-repo flow.** It already installs and turns on a
  one-package repo after confirmation, so suggestions need no new install path.
- **2026-12-08: A separate list instead of the trusted catalog.** The trusted catalog is being
  removed by plan 4qzo8h0s, and "suggested" is a different promise from "vouched for".
- **2026-12-08: System packages stay bundled, and nothing is hosted.** Decided by the user.

## Review

### Findings

- [x] The Suggested paragraph in `docs/user/reference/config-control-panel.md` absorbed the
      Local tab's setup-steps lead-in — fixed (a59ab214)
- [x] The plan still titled the section Suggested after 57064353 retitled it Suggested Skills and
      dropped its description line — fixed in review (plan record and Decision Log)
- [x] The plan described `addedAs` as exact URL equality and omitted the section's recovery redraw,
      both changed by a13303f0 — fixed in review (plan record, Validation rows, Decision Log)

### Verification

- Validation pass 1 at da06856a (fresh-context subagent): 1 actionable fix finding, fixed.
- Validation: clean on pass 2 at a59ab214 (fresh-context subagent).
- Local gate `scripts/test/test-cli.sh --quiet` at da06856a: 425 passed, 1 failed. The failure is a
  base failure: `scripts/test/cli-surface-integration-check.mjs` ("single-repo refresh should leave
  other cached ahead repos in the main list", a terminal-menu timing check) fails intermittently on
  `main` at cf056c39 too: 2 of 6 runs there, 3 of 4 on this branch, same assertion.
- `bash scripts/doctor.sh --quiet` → passed (102 checks).
- CI at a59ab214: Linux, macOS, and Windows passed (macOS on a retry; GitHub assigned no runner the
  first time).
- Review 2026-12-10: `roborepo plans sync-base --base main` merged main (f39e2069) cleanly at
  45d475a2348b7724b27330ab163648c6fb458c0e; pushed.
- Review 2026-12-10 at 45d475a2: `node scripts/test/package-source-git-check.mjs` → ok;
  `node scripts/test/portal-package-routes-check.mjs` → ok; `node scripts/test/cli-command-catalog-check.mjs`
  → passed; `npm run test:portal-ui -- package-sources` → 14 passed.
- Review Validator pass 1 at 45d475a2 (fresh-context subagent, covering a13303f0 and 57064353,
  which landed after the last validation): 2 actionable fix findings, both plan text, fixed in the
  plan record. No code findings; the docs already matched the code.
- CI at 45d475a2348b7724b27330ab163648c6fb458c0e: Linux, macOS, and Windows passed.
- Approval 2026-12-10: the user answered "Approve" to the /plan-review question naming commit 45d475a2 in the post-merge session (PR #148 merged as 9ff79918).

### Result
- Status: complete
- Reviewed implementation commit: 45d475a2348b7724b27330ab163648c6fb458c0e
- Base commit: f39e2069a31d5d634b32432fdb259733208de4cf

### Approval
- Decision: approved
- Reviewed implementation commit: 45d475a2348b7724b27330ab163648c6fb458c0e
- Confirmed by: human

## Verification

- Gate: CI at 17225d7781962587865759007439b1e85b19e585 (main, which contains this plan's merge) passed on Linux, macOS, and the Windows installer. CI at the merge commit 9ff79918 was cancelled when the next merge to main started its run, so 17225d77 is the first green run that covers this plan.
- Plan checks on main at 17225d77: `node scripts/test/package-source-git-check.mjs` → ok; `node scripts/test/portal-package-routes-check.mjs` → ok; `node scripts/test/cli-command-catalog-check.mjs` → passed; `npm run test:portal-ui -- package-sources` → 14 passed.
- Docs of record checked against the landed code: `docs/internal/package-sources.md`, `docs/user/reference/roborepo-cli.md`, `docs/user/reference/config-control-panel.md`, `manifests/inventory/README.md` all describe suggested sources. Every file under Where the code goes exists with the named functions, route, command definition, and section.
- The later merge 17225d77 (#151) touches none of this plan's files.
- Approved commit: 45d475a2348b7724b27330ab163648c6fb458c0e (approval fresh)
- Absorbing commit: 9ff79918baeaf15975c2a7025af34d8ad31dd7de
- Not verified: nothing beyond the entries recorded under Review.
