# Plans Portal Reference

## Purpose

The Plans portal is a built-in RoboRepo portal page for local Markdown planning documents. It is
paired with the optional plan suite: the `plan-suite` package, which installs `/plan-write`,
`/plan-promote`, `/plan-execute`, `/plan-review`, `/plan-close`, and `/plan-archive`.

## Concept Model

| Noun | Meaning | Source of truth |
| --- | --- | --- |
| Repository | A repository RoboRepo knows about, found through auto-discovery or an added folder | repository registry, managed under **Manage repositories** |
| Checkout | The main checkout, or one of its linked worktrees | Git |
| Plans worktree | The reserved, locked worktree of the remote branch `origin/repo-plans`, a rebuildable checkout at `<worktreeRoot>/<worktreeRepoName>/repo_plans`. It never counts as a checkout | Git |
| Plan | Markdown file under `plans/**/*.md` on the plans branch | `origin/repo-plans` |
| Lifecycle | Folder under `plans/` | path, not frontmatter; the folders and moves are declared in `manifests/platform/plan-lifecycle.json` |
| Structure | Whether the plan has every required section and field for its folder | parser/validator |
| Plan freshness | Relationship between `reviewed_commit` and Git HEAD | Git metadata |
| Review outcome | Open findings and the recorded approval in the plan's `## Review` section | the plan |

Lifecycle folders, in order:

```text
backlog
ready
active
review
completed
archived
```

Root-level `plans/*.md` files are reported as `unclassified`. Structure and plan freshness are
not lifecycle stages, and neither is a human's approval.

## What The Portal Writes

The portal writes through the same plans store as the CLI, and each write is one commit on the plans
branch, pushed automatically:

- `plans-order.json`, when you press **Save** in Backlog's Prioritize mode or pin a namespace. See
  [Backlog](#backlog).
- A plan's move to Archived, from **Archive** in Backlog.
- An uploaded plan, from [Import Plan](#import-plan).

Every other lifecycle move and plan edit comes from the plan suite's commands. No write changes a code
branch. Which repositories Plans reads is RoboRepo state, not a property of any repository.

## Which Repositories Plans Reads

Plans reads every visible repository RoboRepo knows about that has a recorded checkout; see
[Repository sources](repositories.md#repository-sources) for how repositories become known. A known
repository is read without a separate "include in Plans" step. Ignored repositories are left out.

For each repository, Plans reads `plans/**/*.md` in its plans worktree, which holds the one copy of
every plan. A plan in Active or Review still appears on a machine that lacks its implementation
worktree; only `plans preflight`, `plans landed`, and `plans close` refuse there, with the reason.

The worktree is read as it is on disk. Starting the portal and pressing **Refresh** fetch from the
remote and push pending commits. A repository whose pending commit overlaps a remote
change to the same plan reports it for a person to resolve with Git; nothing is discarded.

### Scan state

Each repository carries a scan state, and a repository Plans has not read is never reported as having
zero plans:

| State | Meaning |
| --- | --- |
| `scanned` | The plans worktree was read. |
| `not-set-up` | The repository has no plans worktree yet. Its plan files, if any, are untouched. Run `/plan-suite-init`. |
| `unavailable` | The repository has recorded checkouts, but none is readable now. |
| `error` | Reading failed; the page lists the error without a filesystem path. |

Home's per-repository plan counts read the same states: a repository without a `scanned` state shows
that Plans has not scanned it.

### Branch protection notice

On load and on **Refresh**, the page reads the
[branch protection](roborepo-cli.md#branch-protection) status of each `scanned` repository whose
remote is on GitHub. The read runs apart from the plan list, one repository at a time, so a slow
answer from GitHub never delays the plans. A read that fails or times out shows nothing.

A repository in one of these states gets one line above the board:

| State | Who sees the line | The line says |
| --- | --- | --- |
| `missing` | Everyone | Which protection is absent and what that allows, such as plan history being deleted or rewritten |
| `conflicting` | Everyone | Which rule, from which ruleset, or which classic branch protection setting will refuse plan saves |
| `drifted` | Repo admins | Which RoboRepo ruleset no longer matches the policy |

A `missing` or `drifted` line offers a repo admin **Protect**, which runs the same steps as
`roborepo protect` and then opens the status panel with the result. A `missing` line seen by anyone
else names the signed-in GitHub account and says a repo admin must run `roborepo protect`. A
`conflicting` line offers no Protect, since the fix is in another ruleset or in the branch
protection settings. Every line has
**Details**, which opens the status panel.

Each viewer sees a line once. The browser remembers, per repository, the state and admin flag it
last showed; nothing is written to the repository. The line returns only when one of these changes:

| Change since the line was last seen | Line returns? |
| --- | --- |
| The account becomes a repo admin | Yes, now with **Protect** |
| The state becomes `missing` or `conflicting` from another state | Yes |
| The state becomes `drifted`, for a repo admin | Yes |
| Anything else, including a move to `protected`, `unmanaged`, or `unavailable` | No |

After a line has gone, the status stays available from the repository's **Branch protection** menu
item on [Home](repositories.md#branch-protection).

The page and the panel use two routes. `:id` is the repository's canonical id, percent-encoded:

| Route | Does |
| --- | --- |
| `GET /api/repositories/:id/protection` | Returns the status report: the JSON of `roborepo protect --check --json` without its `changes` and `refusal` fields |
| `POST /api/repositories/:id/protection` | Runs one action from the body, `{ "action": "protect" \| "skip" \| "unskip" }`, and returns the report after it. Like every portal write, it requires the portal's origin and token |

### Onboarding

The page shows one call to action at a time:

| Step | Condition | Plans shows |
| --- | --- | --- |
| 1 | plan-suite package disabled | The plan suite banner |
| 2 | No repository has a recorded checkout | The same repository empty state as Home: **Enable auto-discovery of active repos**, then **Add a folder** |
| 3 | Repositories known, none scanned | `Not scanned yet: N repositories`, with **Manage Repos** |
| 4 | Repositories scanned, no plans | `No plans found in N repositories`, with **Manage Repos**; with a repo selected, `No plans yet found in <repo>` on the page itself (no panel) and **View All Repos**, which clears the repo filter |
| 5 | Plans found | The plan board under one sticky row that pins just below the site header: the lifecycle title with **Refresh** (an icon; rescans plan files on disk, since the board does not poll), the lifecycle tabs, and **Filters** at the far right. On narrow screens the tabs collapse into a menu on the left and Refresh moves to the right of Filters. Filters in effect show as removable tags under the row |

### Repository scope

The repo selector (labeled **Viewing**), in its own row in the pinned portal header, narrows Plans to one repo; the choice is the
URL's `?repo=` parameter and carries over to Agents. Scoped, the header count and
the onboarding steps above describe that repository alone, and a repository Plans has never read
shows as not scanned. Search and the other filters stay as they are when the scope
changes. A link that names a repository RoboRepo no longer lists shows **Repo unavailable**
instead of any plans, with an action to show all repos.

**Filters** opens a popup (search, blocked, structure, plan freshness, health). Changes are drafted there and
applied by **Update**, which stays disabled until something differs from the filters in effect; **Cancel**,
the close button, Esc, and the backdrop discard the draft.

### Backlog

Backlog answers "what do I build next?" one namespace at a time. Every other lifecycle tab keeps its
flat list of cards across all selected repos.

| You have selected | You see |
| --- | --- |
| **All repos** | Repos with Backlog plans, each with its ready, unprioritized, and total plan counts. A plan is ready when it is prioritized, has no blocker, and every prerequisite is completed |
| A repo | **Next up**, then **All Plans**: its namespaces with Backlog plans, pinned ones first, each with the same counts; **No namespace** last, when any plan lands there |
| A repo and namespace | **Details**: prioritized cards, under a banner counting plans that need prioritization. **Prioritize**: **Needs prioritization**, then **Prioritized** |
| A repo and **No namespace** | Each file's exact name, its findings, and **Copy Repair Prompt** |

The namespace is the URL's `?namespace=` parameter, so reload and back/forward keep your place.
Backlog descriptions show 190 characters. Resting the pointer on a plan's title and description for a second reads on to twice that, over the page, without moving what follows.

Filters narrow the directory counts and the Details cards. Prioritize always shows the whole namespace
and hides Filters, because moving a row among hidden rows has no defined result.

A plan's namespace is the longest approved `<namespace>-` prefix of its filename. It is derived on
every read and never stored. On a repo's screen the breadcrumb's repo name switches to another repo with Backlog plans. Inside a namespace the breadcrumb names it and switches to another one, a Next up
card shows it as a badge, and **Waiting on** does for a prerequisite in another namespace; the H1 is untouched. Approved means the keys of `plans/plans-config.json` plus the universal
namespaces. A repo with no config shows one **No namespace** row with its plans as ordinary cards and
a warning pointing to the `/plan-suite-init` skill, since it never adopted the convention. A malformed config is
reported as an error and every plan shows under **No namespace** until it is fixed.

**Next up** shows the same cards as Details, at most one per namespace: its highest-ranked plan with no
blocker and with every unfinished prerequisite already in Ready, Active, or Review. An unranked plan never
appears, so a repo with nothing ranked shows no Next up. Namespaces stay in directory order, so pinned
ones lead. Filters narrow it, and a card's namespace badge opens that namespace.

**Waiting on** lists a Backlog plan's unfinished prerequisites in Details and the drawer, each with its lifecycle
and a link that opens it. A prerequisite in another namespace also shows that namespace's badge. Outside the
drawer, the badge opens that namespace, as the namespace filter does, when the namespace has plans in Backlog.
Prioritize lists only the prerequisites its tree does not draw. Prerequisites never affect another namespace's order.

**Details and Prioritize** show prioritized plans in the same order. Details is always flat cards, and its banner's
**Prioritize Now** opens Prioritize. A namespace with only unprioritized plans opens in Prioritize directly. Prioritize shows compact rows and groups linked plans, and Save returns to
Details:

- Plans connected by direct `depends_on` edges, both ends in this namespace's Backlog, form one block
  that moves as a unit. A join or fork is one block too; listing `B` before `C` claims nothing about
  `B` and `C`. A prerequisite in another lifecycle or namespace connects nothing, so once a shared
  prerequisite leaves Backlog its dependents become separate rows that keep their positions.
- A block is drawn as a tree. A link already implied through another prerequisite is dropped, so if `E`
  needs `A` and `C`, and `C` needs `A`, then `E` sits under `C`. A plan with several real prerequisites nests
  under the last to finish and names the others under **Also needs**.
- **Prioritized** controls, right side, in order: **Move to top**, **Move up**, **Move down**, **Move to
  bottom**, **Return to unprioritized**, drag handle. Dropping a row on the **Return to unprioritized** zone
  below the list does the same as the control: the row goes to the top of **Needs prioritization**, and Save
  takes it out of the order.
- **Needs prioritization** controls: **Move down** (to the top of Prioritized), **Move to bottom**, **Archive**, drag
  handle.
- A namespace with a dependency cycle or a missing prerequisite shows why and locks its controls.

**Archive**, the trash icon beside each unprioritized plan's modified time, retires that one plan without
waiting for Save, even when it sits in a linked block. It asks for a reason, then asks once more, and
commits the move to the plans branch and pushes it, whatever your code checkout is on. It stays disabled while a draft has unsaved changes. Plans that depended on the
archived plan stop depending on it, as described under the `archive` transition.

Moves stay in a draft. **Save** writes the namespace's whole order at once; **Cancel** discards the
draft at once. Leaving a dirty draft by any route (the mode toggle, a lifecycle tab, the repo
selector, a header link, back or forward) first shows "Your prioritization changes have not been
saved." with **Save and Continue**, **Discard Changes**, or **Keep Editing**. Closing or reloading the tab raises the browser's
own prompt. If the namespace changes underneath a draft (another tab, an edited `depends_on`, a
config edit), **Refresh** or **Save** marks it stale: nothing is overwritten, and you discard it and
start from the current order.

**The order file.** `plans/plans-order.json` holds one array of plan ids per namespace. A Save commits
and pushes it. A missing file means every plan is
unprioritized. Priority is never compared across namespaces or repos.

```json
{ "schemaVersion": 1, "namespaces": { "portal": ["h3j4k5m6", "a1b2c3d4"] } }
```

The order you see is calculated on every read, and a read never writes:

| Change | What you see | The file |
| --- | --- | --- |
| A new independent plan | Needs prioritization | Unchanged |
| A plan connected to a ranked plan, by a new plan or a new `depends_on` | Its whole group is ranked at the earliest ranked member; Prioritize says what moved | Written at the next Save or `order place` |
| A removed `depends_on` | The plans keep their positions | Unchanged |
| A plan leaves Backlog | Ignored; the others keep their relative order | Pruned at the next write |
| The file names an unknown plan | Excluded, with a finding | Preserved |
| The file has a namespace that is no longer approved | Excluded, with a finding | Preserved |
| A pin names a namespace no longer approved | Ignored | Pruned at the next write |
| The file cannot be parsed | Every plan unprioritized, with a finding; Save and pinning refuse | Never overwritten |

A plan with no `id`, or a duplicate one, stays in Needs prioritization with no controls.

### Pinning a namespace

The pin on a namespace's row lifts it above the others on the repo screen, and lifts its plan the same
way in **Next up** and in the breadcrumb's namespace menu. Pinned namespaces appear in the order they
were pinned, then the rest alphabetically. A pin takes effect at once, with no Save, and is stored as
a `pinned` list in `plans-order.json`. It changes the order between namespaces only, so each
namespace's own plans keep their order. A pin stays while its namespace has nothing in Backlog, so it
still applies when the next plan arrives.

### Limits

- maximum document size for rendering/prompt embedding: 1 MiB
- maximum plan files per repository checkout: 500

Hidden files, editor swap files, backup suffixes, and symlink escapes outside the checkout are
skipped.

## Plan Parsing

Frontmatter supports a strict YAML-compatible subset:

```yaml
key: scalar
key: []
key:
  - item
```

Supported managed fields:

- `id`
- `next_action`
- `blocked_by`
- `depends_on`
- `related`
- `reviewed_commit`
- `worktree`

Unsupported syntax produces warnings rather than guessed behavior. Duplicate keys, invalid IDs, and
non-array relationship fields are warnings. Any other key, such as a leftover `priority` line, is
ignored.

The Markdown parser extracts:

- H1 title
- headings
- Markdown checkbox tasks
- excerpt
- the `## Review` record: open and total findings under `### Findings`, and the `Decision`,
  `Reviewed implementation commit`, and `Confirmed by` lines under `### Approval`

`### Result` separately records review `Status`, its `Reviewed implementation commit`, and
`Base commit`. `roborepo plans approval <plan> --json` reports that review's freshness under
`review`, with changed implementation or base paths, independently of the human approval state.
The portal's approval indicator continues to reflect `### Approval`; a complete review awaiting
your answer is not an approval.

### Worktree association

`worktree` is optional. When set, it holds Git's administrative name for the linked worktree
implementing the plan — the `<name>` in `.git/worktrees/<name>`, not the checkout directory and not
the branch. It never holds a path. New and repaired plans get an empty `worktree:` line; older plans
without the line stay valid. `/plan-execute` records the value through `roborepo plans start`,
which commits it to the plan on the plans branch and validates it before implementation moves into
the worktree.

Home uses the value to show an active or review plan as its worktree's checkout row. Anything short of one
exact match leaves the plan as its own row with a badge: **no worktree** for an empty value,
**worktree not listed** for a worktree Git has that Runtime does not list, **worktree missing** for
a name Git has no worktree for, **worktree ambiguous** for a name claimed by two plans or matching
more than one checkout, and **worktree status unknown** when Runtime is unavailable. See
[Repositories](repositories.md#repository-cards).

The plan row's worktree dropdown offers **Stop Server** and **Delete Worktree**; the deletion
confirmation names the plan that claims the worktree and warns that the plan's progress
recorded there will no longer be shown in Plans. Automatic worktree cleanup never
removes a worktree an active or review plan names. `/plan-close` removes it as its last step, once the plan is
in `completed/` and every removal guard passes. See
[Worktree states and cleanup](repositories.md#worktree-states-and-cleanup).

## Validation

A complete structure requires:

- H1 title
- frontmatter `id`
- Summary section
- Goals or desired outcome section
- Current state or Context section
- Proposed design or Implementation plan section
- Validation, Acceptance criteria, or Success criteria section
- `next_action` for backlog, ready, active, and review plans

Other warnings include:

- unclassified root-level plan file
- duplicate plan IDs in a repository
- missing dependencies
- self-dependency
- completed plans with unchecked tasks, blockers, or next action
- oversized documents

Warnings are surfaced in the list view and document drawer. They do not move files automatically.

Section requirements are matched by heading label against a synonym list, so `Purpose` satisfies
Summary, `Current behavior` satisfies Context, and so on.

## Lifecycle Changes

The Plans page has lifecycle tabs for browsing: Backlog, Ready, Active, and Review as tabs, with
Completed, Archived, and Unclassified behind the ⋮ menu. It does not offer a lifecycle dropdown or
move dialog. The plan suite's commands move plans, each through one `roborepo plans` transition:

| Move | Transition | Run by | Refused unless |
| --- | --- | --- | --- |
| backlog → ready | `promote` | `/plan-promote` | the plan has no findings against the Ready requirements, its filename passes the naming rules, and `plans-config.json` can be read |
| ready → active | `start` | `/plan-execute` | a linked worktree has the given name, the plan meets the Active requirements, its filename passes the naming rules, and `plans-config.json` can be read |
| active → review | `submit` | `/plan-execute` or `/plan-review` | the completion preflight passes |
| review → active | `reopen` | `/plan-review` | (none beyond the common checks) |
| review → completed | `close` | `/plan-close` | the approval is fresh, the branch landed, and the plan has no findings against the Completed requirements |
| backlog, ready, active, or review → archived | `archive` | `/plan-archive` | a reason is given |

A transition runs from any checkout, refuses when a path it would change has uncommitted edits in the
plans worktree, commits only the plan's old and new paths to the plans branch, pushes, and approves
the result only after six checks read fresh from Git. No code checkout changes.

`archive` also removes the plan from the `depends_on` and `blocked_by` lists of unfinished plans, in the
same commit, so nothing keeps waiting on it. It does not rewire a chain: archiving B in A → B → C leaves C
with no link to A. It refuses when one of those plans has uncommitted edits in the plans worktree. `related` entries stay, as do the
archived plan's own lists and those of completed and archived plans, which are history. A refusal changes nothing; repeating a move that already happened commits nothing. A commit that fails restores the files it
touched, so the move either lands whole or not at all. The
page can still show validation findings for a plan that needs repair.

## Git Metadata

For Git repositories, the scanner attempts to collect:

- HEAD
- branch
- last commit date for each plan file
- file status
- plan freshness from `reviewed_commit`

Plan freshness says whether the document was checked against the code, not whether anyone
approved the work:

| Value | Shown as | Meaning |
| --- | --- | --- |
| `never-reviewed` | never checked | no `reviewed_commit` |
| `current` | checked, current | `reviewed_commit` equals HEAD |
| `possibly-stale` | possibly stale | `reviewed_commit` is an ancestor of HEAD |
| `unknown` | freshness unknown | commit is missing, unavailable, or not in current history |

Repositories without Git remain browsable.

## Package Integration

The plan suite is one optional package. `plan-suite` holds the seven plan skills, including
`/plan-suite-init`, and the always-loaded Plan or No Plan and Session Titles Name the Stage rules.
Rules only plan sessions need (code never cites a plan, plan records stay plan-specific, plans
change through the CLI) load with the plan skills, from `/plan-write`'s plan schema reference.
The Copy menu gates its workflow actions on `plan-suite`, and the onboarding banner enables it
through `/api/config/packages/bulk`.

When `plan-suite` is disabled:

- `/plans` remains available, behind the onboarding banner
- copying the absolute file path and repository-aware context remains available
- workflow prompt actions stay hidden in the Copy menu

When enabled:

- each of the seven plan skills is a manual skill with Markdown command wrappers for Claude
  and Codex
- the Copy menu uses the lifecycle actions from the plans snapshot. It filters out **Update** and
  offers these commands

  | Lifecycle | Actions |
  | --- | --- |
  | Backlog | Promote when prerequisites are complete, Archive |
  | Ready | Start, Refine, Archive |
  | Active | Continue, Review, Archive |
  | Review | Review, Fix findings, Close, Archive |
  | Completed, Archived, or Unclassified | — |

- backlog cards with unfinished `depends_on` entries show the Copy menu followed by **Waiting on**
  and that list instead of Promote; their card and popup menus omit Promote. IDs resolve within the
  same repo, each prerequisite's title links to it, and a missing one shows its ID and `not found`
  with no link. Dependencies in the `completed` lifecycle are omitted; when all dependencies are completed, Promote returns to the card and
  popup menus. The frontmatter retains the dependency history. Other backlog cards lead with
  Promote, and ready cards lead with Start. Unblocked review plans lead with Close
  when approved, or Review otherwise. Active plans keep their commands in the Copy menu until
  execution moves them to review. Close still verifies that the PR merged before completing a plan
- modified time and document warnings sit in a compact, right-aligned column on wide
  cards and a row below the description on smaller screens. Modified time uses a clock icon and
  a short age such as **2 hrs**; its tooltip gives the exact date. The bottom row keeps the primary
  action and Copy menu at the left, with blockers, open review findings, and task progress at the right
- Copy menus use compact labels with copy icons and flush hover backgrounds.
  **Copy file path** sits below a divider. It and the separate path button in the drawer header
  both copy the plan's absolute path. Shared copy controls confirm with a green check while keeping
  their original labels
- an active or review plan whose worktree has merged shows a **merged** completion badge; the same
  status is visible in the detail drawer
- every action copies a prompt; the page never runs a command or moves a plan for one
- a workflow prompt for one plan carries a `Session title: /<command>: <plan title>` line after its
  command line, in both repo-aware and portable mode; the agent and the Claude title hook read it

## CLI

Suite skills run these commands rather than re-deriving the rules they implement. A command works
from any checkout of the repository, and takes a plan id or a store-relative path such as
`plans/ready/x.md`. Every change to the plans branch is one commit of only the affected paths, pushed
automatically. Each transition (`promote`, `start`, `submit`, `reopen`, `close`, `archive`) exits 1
when it refuses or a post-commit check fails. With the remote unreachable, or refusing the push
through a hook or branch rule, a change exits 0, keeps the commit, and reports `synchronized: false`
with Git's reason; the next change or portal Refresh pushes it once the remote can be reached and
accepts it. `--base` names the code branch the gates compare against:

| Command | What it does |
| --- | --- |
| `roborepo plans init [--worktree-root <path>] [--repo-name <name>] [--json]` | Creates or reconnects `origin/repo-plans` and the reserved worktree, recovers a missing local checkout, recreates a deleted remote branch from this clone's copy, and pushes pending commits. Also adds a root `README.md` explaining the orphan branch when the branch has none; one already there is kept as written (`readme`: `added` or `present` in `--json`). Never reports a local-only success, and never replaces an occupied path. Running it again changes nothing. |
| `roborepo plans show <plan> [--local] [--json]` | Refreshes from the remote and prints a plan. `--local` reads the current checkout without locking the store or contacting the remote. With `--json`, it reports `synchronized: false` and says synchronization was skipped. |
| `roborepo plans show <plan> --out <folder>` | Writes the plan into an existing folder under its own filename, then prints the path and the `roborepo plans save` command for it. The folder must be a temporary or scratch folder outside every Git checkout, and an existing file is refused, never overwritten. |
| `roborepo plans save <file.md> [--json]` | Validates and commits a plan: a new one enters `backlog/` under the file's name, and an existing `id` keeps its path whatever the file is called. Refuses a change to `id`, `worktree`, or `### Approval`. |
| `roborepo plans approve <plan> --commit <sha> --confirmed-by <who> [--json]` | Records `### Approval` for one exact implementation commit. |
| `roborepo plans config namespaces <file.json> [--json]` | Replaces the config's `namespaces` after validating them. |
| `roborepo plans validate [<plan>] [--json]` | Reports the deterministic findings the Plans page shows, for one plan (by id or path) or every plan in the current repo. Also reports problems with `plans-config.json` and `plans-order.json`, which belong to no one plan (`repositoryFindings` in `--json`). Exits 1 when a blocking finding remains, and a file that cannot be read is blocking even when validating one healthy plan. |
| `roborepo plans promote <plan> [--base <branch>] [--json]` | Moves a backlog plan to `ready/`. On a ready plan it records nothing new. Refuses, with the findings and a repair prompt, a plan that does not meet the Ready requirements. |
| `roborepo plans start <plan> --worktree <name> [--base <branch>] [--json]` | Records the worktree in the plan, moves a ready plan to `active/`, and validates the transition. On an active plan it records a replacement worktree in place. |
| `roborepo plans submit <plan> [--base <branch>] [--json]` | Runs the completion preflight and, when it passes, moves an active plan to `review/`. |
| `roborepo plans reopen <plan> [--base <branch>] [--json]` | Moves a review plan back to `active/` after a requirements change, and marks any approval `invalidated`. |
| `roborepo plans close <plan> [--base <branch>] [--json]` | Checks that the approval is fresh, the branch landed (including squash, rebase, and fast-forward merges), and every `## Post-merge checks` entry is settled with evidence, clears `next_action`, and moves a review plan to `completed/`. |
| `roborepo plans archive <plan> --reason <text> [--base <branch>] [--json]` | Records the reason under `## Archived`, clears `next_action`, clears the plan from unfinished plans' `depends_on` and `blocked_by`, and moves the plan to `archived/`. Never removes a worktree or branch. |
| `roborepo plans preflight <plan> [--base <branch>] [--json]` | Reports whether implementation is complete: no task outside `## Not tested` and `## Post-merge checks` open, no blockers, a clean worktree, a branch with its own commits, and no Review findings apart from open Not tested entries that give a reason. An entry with no reason or evidence (`NOT_TESTED_UNEXPLAINED`, `POST_MERGE_CHECK_UNEXPLAINED`) fails the check, which quotes it. Exits 1 when a check fails. |
| `roborepo plans landed <plan> [--base <branch>] [--json]` | Reports whether the plan's branch landed on the base branch, including squash and rebase merges, and the commit that absorbed it. Verifies an absorbing commit recorded in the plan's `## Verification` (`- Absorbing commit: <full commit id>`) before scanning base history, and says whether it reused that evidence. Read-only. Exits 1 unless landed. |
| `roborepo plans approval <plan> [--base <branch>] [--json]` | Reports the recorded approval as `fresh`, `stale` (with `authoredCommits` and the paths they changed; clean merges of base since approval do not count; when the approved commit left the branch, every path that differs from it), `missing`, `not-approved` (including one a reopen invalidated), `invalid` (including Git older than 2.38, which cannot replay a merge), or `unavailable` (the plan's worktree is gone or detached, so its branch cannot be resolved). `overlapPaths` lists files a clean base merge changed that the branch also changed. The text output names authored commits and counts base changes since the review; `--json` lists them. Exits 1 unless fresh. |
| `roborepo plans report <plan> --command <plan-command> [--outcome done\|not-done] [--next plan-archive] [--base <branch>] [--harness <id> [--current-title <title>]]` | Prints the lines a plan command's closing report copies: a status line (✅ only when the store shows the command's goal state, `Saved` under `plan-write` in any folder, `Already closed` for a completed plan under any other command, 🟡 under `plan-review` when the review is fresh and the approval is not, `⛔ Already archived` for an archived plan under any other command but `plan-archive`, and ⛔ otherwise, naming the folder the plan is in when the command's goal is a folder), the next-step prompts the Plans page would copy for the plan, and a record. For a completed plan the prompts are one per unfinished plan that depends on it and nothing else holds; a dependent still waiting on another unfinished plan or a `blocked_by` entry gets a `Waiting:` record line instead. The record also holds a `Plan doc:` link to the plan file on its Git host, when a shipped provider serves that host and the remote plans branch already holds the file; otherwise it holds the plan's path when no prompt names it, and its worktree's branch. `--outcome not-done` lowers the status and never raises it; under `plan-promote` it also makes the next step another `/plan-promote`. `--next plan-archive` replaces the next steps with the plan's `/plan-archive` prompt (none for a completed or archived plan); `/plan-close` uses it for a superseded or abandoned plan. Prompts name the repo as the Plans page does, by its remote. The output is text only (a `--json` from older instructions is accepted and ignored). `--harness <id>` ends it with a title line, which the agent reads as the last line only: `Rename this session to: <title>`, where the title is the `--current-title` with the status line's mark (and any earlier mark and badges replaced) in front, followed by the badge of each reviewer that has reviewed the plan's open pull request at any commit, read from the plan's worktree (🐇 for CodeRabbit, once it submitted a review or answered a review request with "Action performed"). When the Git host was unavailable (unreachable from a report piped or chained in a sandboxed shell, or not signed in), a `Reviewer badges not read: <reason>. …` line comes just before the title line, asking for a plain rerun if the report was piped or chained. `Session title not marked: …` when the harness declares `session-title-rename` and no `--current-title` was given, and `Session title unchanged.` when the harness does not declare it or the current title is not a stage title; an unknown harness, or `--current-title` without `--harness`, is a usage error. Without `--harness` the output is unchanged and no host is read. Read-only. Exits 0 whenever the plan resolves, 1 when it does not, 2 on a usage error. |
| `roborepo plans sync-base [--continue] [--base <branch>] [--json]` | From a plan's linked worktree, merges the base branch into its branch; does nothing when up to date, or when the base already absorbed the branch (state `landed`, with `absorbingCommit`). Pauses on conflicts and exits 1; `--continue` refuses while conflicts or markers remain, then commits the merge. First fetches the base's upstream and fast-forwards a stale local base, only as a pure fast-forward and only when the checkout holding it is clean; refuses otherwise, and refuses a dirty worktree. When the fetch fails it uses the last fetched copy; `baseUpdate.fetch` in the JSON reads `fetched`, `failed`, or `local` (an upstream that is a local branch). Never merges into the base branch. |
| `roborepo plans session-title --harness <id>` | The plan-suite title hook. Reads the harness's prompt-hook input on standard input and, when the prompt starts a plan stage, prints the output that titles the session (see Session titles in the plan-suite guide). Prints nothing and exits 0 otherwise, including on malformed input or a harness without the `session-title` capability. |
| `roborepo plans skill-gate --harness <id>` | The plan-suite paired-skill gate. Reads the harness's shell-tool hook input on standard input; when the command is a plan-store write (`save`, `approve`, `promote`, `start`, `submit`, `reopen`, `close`, `archive`) and a plan command loaded in the session is missing a skill its Paired Skills table marks `requires` and `Always`, prints the output that refuses the command, naming each missing skill. Prints nothing and exits 0 otherwise, including on malformed input, an unreadable transcript, or a harness without the `paired-skill-gate` capability. |
| `roborepo plans stop-servers <plan> [--dry-run] [--json]` | Sends `SIGTERM` to the processes listening on a port from inside the plan's linked worktree, then reports each as `stopped`, `still-running`, `gone`, `changed` (PID reused), or `failed`. An agent session listening there is listed as `left alone` and never signalled. A plan without a worktree stops nothing. Exits 1 when a server survives, cannot be signalled, or cannot be told apart from an agent session. macOS only, like Runtime discovery. |
| `roborepo plans order place <plan> [--top\|--bottom] [--json]` | Records a Backlog plan's position in its namespace's order. A plan connected to a ranked plan but not yet in the file joins its group, and any flag is ignored. `--top` or `--bottom` otherwise moves the plan with its group. With neither, a plan that is not ranked stays in Needs prioritization and nothing is written. Lists automatic moves. Exits 1, writing nothing, when the plan is outside Backlog, has no approved namespace, or has a missing or duplicate `id`; when its namespace's dependency graph needs repair; or when `plans-config.json` or the order file cannot be read. |
| `roborepo plans repair <root> [--dry-run]` | Scaffolds frontmatter (a fresh opaque `id` and a placeholder `next_action`) for plan docs missing it in every repo under `<root>`, so the portal can read them. `--dry-run` lists them without writing. Exits 1 when a repo cannot be read. |
| `roborepo package status <id> [--json]` | Prints one package's `available`, `enabled`, and live `status`, so a suite skill can tell a disabled helper skill from a drifted one. |

## Import Plan

The **+** button immediately right of **Filters** opens the Import Plan dialog, which takes a `.md`
file. It targets the repo the page is scoped to; under All repos it asks which repo.

The dialog previews the title, id, filename, and target folder before saving. A new plan enters
`backlog/`. An existing id shows a diff and asks you to confirm the update. Saving is the same
operation as `roborepo plans save`, so it can't change a plan's lifecycle or approval. Validation
errors and whether the push reached the remote appear in the dialog.

## Not Tested Entries

A plan's `## Not tested` section lists built work that no test covers, one checkbox per entry.
Unchecked entries on an active, review, or completed plan produce the `UNCONFIRMED_NOT_TESTED`
finding. An open entry that says why an agent cannot clear it (`Needs a person:` or `Blocked:`)
does not block the move to review, and `/plan-close` refuses to close a plan while any remain.

On an active or review plan, an unchecked entry with neither reason, and a checked entry with no
evidence after a ` — ` dash, produce the `NOT_TESTED_UNEXPLAINED` finding, which quotes each entry.

| Where | `NOT_TESTED_UNEXPLAINED` |
| --- | --- |
| `roborepo plans validate`, the Plans page | Reported as advisory |
| `roborepo plans save`, moves into `active/` (start, reopen) | Accepted without a report |
| `roborepo plans preflight` and the move into `review/` (submit) | Refused |
| Review Result freshness (`roborepo plans approval`) | Incomplete while a checked entry has no evidence |
| Completed plans | Not computed |

Headings and checkboxes inside fenced code blocks never count as plan structure.

## Post-merge Check Entries

A plan's optional `## Post-merge checks` section lists checks that need the landed base branch. An
open entry that says why (`Needs the merge:`) is no finding until the plan closes. It counts as an
open task in the plan's progress, as a `## Not tested` entry does.

| Finding | Raised for | Where it is refused |
| --- | --- | --- |
| `POST_MERGE_CHECK_UNEXPLAINED` (advisory) | Active and review plans: an open entry with no `Needs the merge:` reason, or a checked one with no evidence after a ` — ` dash. Completed plans: only the checked one | `roborepo plans preflight`, the move into `review/`, and `roborepo plans close` |
| `UNCONFIRMED_POST_MERGE_CHECK` (blocking) | Completed plans: any open entry | `roborepo plans close` |

Both quote the entries. `/plan-close` settles them; see
[Post-merge Checks](../guides/plan/lifecycle/plan-suite.md#post-merge-checks).

The Plans page uses the normalized package catalog state. It does not inspect skill symlinks directly.

## Security And Privacy

- The portal binds to loopback only.
- The browser never sends file paths; the server reads only plans it discovered itself.
- Repository sources scope repository discovery; their paths appear only in the Manage repositories
  dialog.
- Plan records and `/api/plans` responses, including scan errors, do not expose absolute paths. The
  one exception is `/api/plans/document`, which returns the opened plan's path for the drawer's copy
  button.
- Portable prompts requested through the API use repository name, relative path, metadata,
  warnings, and bounded excerpts; the portal's Copy menus offer repository-aware prompts only.
- The browser does not execute document scripts, and writes only the changes described in
  [What The Portal Writes](#what-the-portal-writes).

## Merge readiness and cleanup

`roborepo plans merge-readiness <plan> --json` reports pre-merge readiness with repair instructions.
Besides a fresh committed review and approval, a clean worktree, and a current reviewed base, it
requires the branch's tip to equal its remote-tracking upstream, compared with local refs only; a
repo with no remote passes that check. The reviewed base is current when base itself has been
merged into the branch and every merge was clean, or when base has no implementation changes since
the review and the branch has merged no base commit newer than the reviewed base (a base that later
reverted what the branch merged is behind); when base moves again, the fix is another
`roborepo plans sync-base`.
After durable closure, cleanup uses the shared preservation assessment. Remaining or uncertain
work keeps the checkout and offers a preview followed by **Discard all listed leftovers and
remove** or **Keep worktree**. Discard creates no recovery copy; closure stays committed even if
cleanup fails. See [the cleanup commands](repositories.md#worktree-states-and-cleanup).

## Worktree deletion and plan closure

Home's **Delete worktree** action previews the complete loss before a permanent deletion. It lists
unmerged commits and tracked, untracked, ignored, and disposable content, warns about active plans,
and creates no recovery copy. Changes after preview require a refresh and renewed confirmation.
Deleting a worktree does not close its plan. Conversely, `/plan-close` commits durable completion
before cleanup; unresolved local work can keep the checkout while the plan remains completed.
See [worktree cleanup and discard](repositories.md#worktree-states-and-cleanup) for the shared rules.
