# Repositories in the Portal

The portal Home page is a directory of the repositories RoboRepo already knows about. Settings
is the durable place to review repository discovery and the other cross-portal setup choices. It puts
active checkouts and their running applications first, then links each repository to a persistent
detail page at `/repositories/<urlKey>`.

## Open the directory

Run:

```sh
roborepo web
```

The command opens `/`. On a new machine the directory is empty until you tell RoboRepo how to find
repositories. RoboRepo inspects nothing on the machine — no process observation and no folder walk —
until you take one of the two actions the empty state offers:

- **Enable auto-discovery of active repos** (primary) — RoboRepo watches the dev servers and
  containers you run and remembers the repositories they run in.
- **Add a folder** (secondary) — RoboRepo registers one exact repository, or every repository it
  finds inside a parent folder.

Every repository then looks and behaves the same, however it was found.

## Repository sources

A repository source is a way RoboRepo is allowed to find repositories. There is one built-in source
and any number of folders you add.

| Source | Finds | Default |
| --- | --- | --- |
| Auto-discovery | The repositories your running dev servers and containers run in | Off |
| Repository | That one repository | Added by you |
| Folder | Every repository beneath the folder, using the bounded walk below | Added by you |

Telemetry capture is not a repository source. An agent session adds evidence to a repository a
source already found, so its token usage is attributed there, but it never adds a repository on its
own. A repository you only use with agents appears once auto-discovery or a folder finds it, and its
earlier sessions attach to it then.

```mermaid
flowchart LR
  Auto["Auto-discovery"] -->|records evidence in| Registry["Repository registry"]
  Folder["Folder or repository source"] -->|records evidence in| Registry
  Telemetry["Telemetry capture"] -->|records evidence in| Registry
  Registry -->|lists repositories for| Home["Home"]
  Registry -->|supplies checkouts to| Plans["Plans"]
```

The same repository found by several sources is one repository: identity comes from the Git remote
(or, without one, from the checkout), never from which source found it. Overlapping folders such as
`~/projects` and `~/projects/app` therefore still produce one `app`.

### Test and deleted repositories

Auto-discovery sees agent sessions as well as dev servers, so it also sees the ones that tests start
in throwaway folders. Those do not stay on Home:

| Checkouts | What happens |
| --- | --- |
| All in a temporary folder (system temp or `~/.roborepo/scratch`) | Never added by auto-discovery, and removed if already listed |
| All deleted, including a main checkout | Removed from the list at the next refresh; returns when something runs in the repository again |
| Only linked worktrees were known, and they were deleted | Kept, because the main checkout may still exist |
| On an unplugged drive or unmounted share | Kept |

A missing checkout counts as deleted only when the nearest folder above it that still exists has
visible contents and is not where drives are mounted (such as `/Volumes`). Otherwise it may only be
unavailable, and the repository stays.

This applies only to repositories auto-discovery found by itself. One you added as a folder, pinned,
ignored, restored, or set up worktree cleanup for is kept. Runtime still lists what is running in a
temporary folder while it runs.

### Manage repositories

**Manage repositories** opens one dialog from Settings, Home's heading, the repo selector's **Manage Repos** row on Plans and Agents, and the empty states. Top to bottom it shows:

1. **Auto-discovery** — the Enable button with a sentence explaining that it permits observation of
   active apps and automatic repository enrollment, or, when on, a status line such as
   `On · 4 repos found` and **Turn off**.
2. **Repositories** — one list of every known repository. Each row offers **Pin** and **Ignore
   repository**, whatever found it. A quiet `Found by:` line explains the sources, for example
   `Found by: auto-discovery, ~/projects`. Ignored repositories sit in a collapsed **Ignored** group,
   each with **Restore**.
3. **Add a folder to find more repos** — a folder picker. Where the portal can show one, your
   computer's own folder window opens at once, at your home folder the first time; **Choose
   Folder…** (**Choose Another Folder…** once one is chosen) opens it again. Where it can't, the
   picker browses in the page from your home folder, and the folder in view is the one added. Then
   each added folder with its state, kind, repository count, and **Refresh**, **Disable**, and
   **Remove**. **How folder scanning works** explains the walk.

A path RoboRepo can read is classified for you: a folder with `.git` is a repository,
any other folder is a folder of repositories. A path that is missing or unreadable when you add it
asks which of the two it is. That answer is kept on every later refresh, so a path that becomes
readable never broadens into a folder walk you did not ask for.

### Folder walk

A folder source walks down through subfolders until it finds a repository, and never scans a found
repository's own subfolders as candidates:

```mermaid
flowchart TD
  Root["Folder source"] -->|walks into| Folder["Next subfolder"]
  Folder -->|is checked for| Q{".git?"}
  Q -->|yes: registers| Repo["Repository"]
  Q -->|no: applies| Skip{"Hidden, ignored,<br/>or deeper than 6 levels?"}
  Skip -->|yes: skips| Done["Folder left out"]
  Skip -->|no: continues into| Folder
```

| Rule | Value |
| --- | --- |
| Maximum depth below the folder | 6 levels |
| Time budget per walk | 5 seconds |
| Maximum repositories per walk | 250 |
| Skipped folder names | names starting with `.`, and `node_modules`, `.git`, `vendor`, `dist`, `build`, `.cache`, `coverage`, `.next`, `.venv`, `__pycache__` |
| Linked Git worktrees | registered as checkouts of the known repository; they are not separate repositories |

The walk tracks each folder's real path and never descends into one twice, so symlink cycles end.

### Source states

A folder is refreshed when you add it, enable it, or select **Refresh**. One failed source never
affects the others or the registry.

| State | Meaning |
| --- | --- |
| Not scanned yet | The source has not been refreshed. |
| Healthy | The last refresh read everything it was asked to. |
| Partial | The walk ran out of time or reached the repository cap, or some subfolders could not be read. Repositories it did not reach keep their earlier evidence. |
| Unavailable | The path is missing, moved, or unreadable. |
| No repository here | A repository source's path no longer holds a repository. |
| Error | The refresh failed for another reason. |

### Turning off and removing sources

Turning a source off and removing it have the same effect on repositories:

1. The source's evidence is removed from every repository. Turning auto-discovery off also stops
   Runtime's process scans.
2. A repository still found by another source stays known and unchanged.
3. A repository left with no source is not deleted. It stays listed (the dialog notes `No current
   source`), and the 30-day ageing sweep hides it once it has not been seen for 30 days.

**Forget This Repo** on Home is offered only for a repository with no known checkout, so it never
competes with a source that would find the repository again.

### Home card menu

A repo card's ⋮ menu lists **All Plans** and **Agent Config** (each opens that page already
filtered to the repo, as `?repo=<key>`), then **Pin**/**Unpin**, **Branch protection** for a repo
with a Git remote, **Agent GitHub account** for a repo on github.com, and **Ignore Repo** (**Forget This Repo** for a repo with no known checkout).

### Branch protection

**Branch protection** opens a panel that reads the repo's current
[branch protection](roborepo-cli.md#branch-protection) status from GitHub and shows it in full:

- the state, and for each RoboRepo ruleset whether it matches the policy, differs from it, is
  skipped, or has not been created;
- the CI checks the merge rules require;
- every other ruleset on the repo, marked as covered when the RoboRepo rulesets make it safe to
  delete;
- for a repo on another Git host, or one GitHub offers no rulesets for, the steps to protect the
  branches by hand.

What the panel offers depends on the signed-in GitHub account:

| Account | The panel offers |
| --- | --- |
| Repo admin | **Protect**, when a RoboRepo ruleset is missing or differs from the policy. **Skip merge rules** or **Use merge rules**, to turn the default-branch merge rules off or back on for this repo |
| Anyone else | The account name and the command a repo admin would run |

**Skip merge rules** asks for confirmation first. It turns off the required approval and the
required CI checks on the default branch, for everyone who uses the repo; the plans and integrity
rules stay on. Each button runs the same steps as the matching `roborepo protect` form.

### Agent GitHub account

Agents can act on GitHub as a separate
[bot account](../guides/setup-and-daily-use.md#let-agents-act-as-a-github-bot). Its on/off switch
is **Agent GitHub Account** in Settings. Underneath, the switch is the `github-agent-identity`
package, which points agent shells at the bot's login. The Agents page leaves that package to
Settings, because Settings turns it on only once the bot works: on before then, agents would have no
GitHub login at all.

| Settings shows | Its controls |
| --- | --- |
| Off, agents act as you | **Set it up** opens the bot card on Home |
| The bot is ready, agents act as you | **Turn on**, after a fresh check. Agent sessions already open keep acting as you until restarted |
| On: the bot's login and token expiry | **Details** opens the bot card; **Turn off** makes agents act as you again |
| On, but the bot needs attention | **Fix it** opens the bot card; **Turn off** |

**While it is off**, Home offers the setup in an info notice above the repo list, whenever a listed
repo is on github.com: **Set it up** (or **Turn on** when the bot is ready, or **Fix it** when a bot
exists but needs attention first), and **No thanks**, which hides the offer for good and points to
Settings for later.

**While it is on but the bot cannot sign in** (no bot, an expired or unreadable token, or another
problem), the same spot shows a red warning that agents can't push or open pull requests, with only
**Fix it**, which opens the bot card. It has no **No thanks**; it goes when the bot works again, or
when you turn the switch off in Settings. When the one problem is that agents' git pushes still go
out as you, it has **Update now** instead: that runs `roborepo config apply` (what `roborepo update`
does to your agent settings) and then says that agent sessions already open keep pushing as you until
restarted.

**Once it is on**, the offer is gone and each GitHub repo's card header has an **agent bot** badge,
right-aligned before the icons for the repo's own pages. The dot's color covers both the bot account and that repo:

| Dot | Means |
| --- | --- |
| Green | **ready**: the bot works, accepted its invitation with write (not admin) access, and the branch rules stop it from merging unreviewed work |
| Amber | Agents can work, but something needs you: **renew soon** (the token expires within 14 days or has no expiry date), or **rules unverified** (you are not an admin of the repo, so RoboRepo cannot see who may bypass its rules) |
| Red | Something stops the bot or leaves it unchecked: **not set up**, **token expired**, **needs attention** (an account check failed), **invite pending**, **not invited**, **branch rules missing**, or **too much access** (the bot is an admin of the repo) |
| Grey | **not checked**: GitHub did not answer |

The badge's tooltip names the state. Clicking it (or **Agent GitHub account** in the repo's menu)
opens the repo's card: one numbered list in setup order, and a line saying which item to start at.
Only that item says what to do, with one button; the others show their state and wait their turn.

| Item | Checks | Its button |
| --- | --- | --- |
| 1. **Bot account** | its login | **Open setup**, after you sign it up on github.com |
| 2. **Token** | scopes and expiry | **Open setup**, where you paste the new token (or it moves one out of the keychain) |
| 3. **Agents use the bot** | the Settings switch, and whether your live harness settings include the bot's Git settings (without them `gh` uses the bot but `git push` still goes out as you) | **Turn on**, or **Update now** |
| 4. **Invited to this repo** | write, not admin, access | **Invite the bot** (or **Accept invitation**): invites it as you and accepts as the bot, from the portal |
| 5. **Branch rules** | approval required to merge | **Protect branches**: the same rules as `roborepo protect`, from the portal |

Done items are checked and dimmed, and a wrapped line starts under the item's text. An item done on
github.com (creating the account, creating or renewing the token) carries the address to copy into
the browser where the bot is signed in, instead of a link that would open in your own session. While the bot account is not usable, items 4 and 5
wait. The card from the offer or Settings lists items 1 to 3. A bot with admin access is lowered to
Write on github.com, in the repo's collaborator settings. For a repo someone else administers,
items 4 and 5 say to ask the owner, and the card has a message to copy and send them: invite the bot
with Write access, and the branch rules to add. `roborepo git github status` prints the same message.

**Open setup** opens a terminal running `roborepo git github setup` in the repo's folder (macOS), because
the bot's login and token are typed there, never in the portal. On another OS, or when the terminal
does not open, the command to copy takes the button's place. Coming back to the portal window
re-reads an open card, so it shows what you did elsewhere; **Check again** appears only when GitHub
did not answer. Other repos reuse a result for five minutes.

The routes. `:id` is the repo's canonical id, percent-encoded:

| Route | Does |
| --- | --- |
| `GET /api/agent-identity` | The bot account: state, login, whether the package is on, the token's expiry and scopes, each finding's id, severity, message, and fix, whether **Turn on** is offered, whether the setup offer was declined, and the github.com steps. Never a token. `?fresh=1` skips the five-minute cache |
| `POST /api/agent-identity/enable` | Turns the package on when a fresh read shows that is the only step left; otherwise returns `not_ready`. It takes no body |
| `POST /api/agent-identity/update` | **Update now**: when a fresh read shows agents' git pushes still go out as you, runs `roborepo config apply` (the install step behind `roborepo update`) and returns `applied` with the account read after; otherwise `not_needed`. It takes no body |
| `POST /api/agent-identity/dismiss-offer` | Records **No thanks** to the setup offer, in RoboRepo's state folder. It takes no body |
| `GET /api/repositories/:id/agent-identity` | One repo: its state and findings, whether you administer it, the message for its owner when you do not, and whether the one-click setup works here. `account: "waiting"` while the bot account cannot be used; `{ "applies": false }` for a repo not on github.com. `?fresh=1` skips the cache |
| `POST /api/repositories/:id/agent-identity/invite` | **Invite the bot**: with a working bot, invites it to the repo as you and accepts the invitation as the bot, then returns `invited` with the repo read afresh, or `not_ready` / `refused` with GitHub's reason. It takes no body |
| `POST /api/repositories/:id/agent-identity/setup` | Opens the setup in a terminal and returns `launched`, or the reason it could not. It takes no body: the command and folder are the server's choice |

Like every portal write, the POST routes require the portal's origin and token.

### Ignore repository

**Ignore Repo** — on Home's card menu, Runtime's repository menu, and the Manage repositories
list — hides a repository everywhere: Home's directory and normal Plans entries leave it out, and
later auto-discovery does not bring it back. Restore it from the dialog's **Ignored** group, or from
Runtime's settings.

Runtime's **Hide from Runtime** is different: it only tucks running apps or Compose stacks away on the
Runtime page and changes nothing about the repository.

## Directory order

Home uses the same lifecycle facts as Runtime. It orders repositories as follows:

1. pinned;
2. active;
3. idle, most recently seen first;
4. stale.

Activity that Runtime cannot associate with a canonical repository appears separately as unresolved
activity. It is not promoted into a repository card.

## Repository cards

Each card combines a compact view of several domains:

- **Workspace and Git** — every known main checkout and worktree is named by its branch when
  available. Dirty state, ahead/behind counts, and base-branch drift appear on the same row.
- **Pull request and CI** — a worktree row, including a plan's, links its branch's pull request, with
  GitHub's icon and color for draft, open, closed, or merged. Beside it, a yellow dot, red ✕, or green
  check links to the CI checks. Home shows the open pull request, or the newest when none is open, and
  re-reads them about once a minute while it is open, using your own `gh` sign-in. A plan without a
  worktree row shows none, since nothing records its branch.
- **Running application** — a checkout's promoted primary application is a clickable port. A host
  development server and a Compose-backed application behave the same here. Secondary ports and
  hosting diagnostics remain on Runtime.
- **Plans** — below the main checkout, every active or review plan gets one row, ahead of the remaining
  worktrees. The plan title opens the plan drawer, and its completion ring or **done** sits beside it.
  - A plan whose `worktree` field names a linked worktree Home shows becomes that worktree's row: the
    plan title replaces the branch label, a worktree button opens the branch, worktree name, and path
    (each with its own copy action), one status line such as `dirty · 12 ahead · 0 behind remote`,
    the same Git warnings the row's warning is chosen from, and the
    **Stop Server** and **Delete Worktree** actions, and the port, Links,
    and Git warning stay where the checkout row puts them. The match is exact: the plan's value must
    equal the worktree's Git administrative name, exactly one active or review plan must claim it, and exactly
    one known worktree must carry it. Branch names and checkout paths are never used to guess.
  - Any other plan is its own row with a badge: **no worktree** when it names none;
    otherwise **worktree not listed** (Git has it, Runtime does not list it), **worktree missing** (Git
    has no worktree by that name), **worktree ambiguous** (claimed twice, or more than one checkout
    carries the name), or **worktree status unknown** (Runtime is unavailable).
  - Worktrees no plan claimed follow as ordinary checkout rows: the branch label with its checkout
    tooltip, then the same worktree dropdown a plan's row carries, without the plan file.
  - One unlabeled line closes the list with the repository's Active and Backlog counts and an
    **all plans** link, and says so when Plans coverage is partial. A repository with no active
    plans, or one Plans has not scanned, lists its worktrees as plain checkout rows with no plan
    rows or counts. Completed plans never appear.
- **Agents** — repository-scoped agent configuration is currently unavailable and is labeled that
  way.

### Where worktrees go

Each repo keeps its linked worktrees in one folder outside the repo, the first of these that
applies:

| Repo has | Worktree folder |
| --- | --- |
| A plan store | `<worktreeRoot>/<worktreeRepoName>` from `plans/plans-config.json` |
| A worktree folder you confirmed when turning on cleanup on Home | That folder |
| Neither | `~/.worktrees/<repo name>` |

`roborepo delivery worktree <branch>` creates a new branch in a new worktree there, from the
remote's default branch, and agents run it without asking you. An agent entering a worktree of
the current repo in that folder needs no permission prompt in Claude. Another repo's worktree and
the plan store worktree still ask, even inside that folder, and entering any other folder asks too.

In Codex, the agent asks you to open the new worktree as a new session and edits there. Codex runs
RoboRepo's plan and delivery commands in any repo you trust in Codex, with no update first: its
approval hook approves them for the repo the session is in. Commits go through
`roborepo delivery commit`, which refuses `main`, `master`, the remote's default branch, and your
other protected branches.

### Worktree states and cleanup

Home and Runtime list linked worktrees of a known repository even when no application is running.
Each worktree row shows how it stands:

| Shows | Means |
| --- | --- |
| a port in the actions column, or none | something is running in it, or nothing is |
| **merged** (a purple pill; its tooltip names the base branch) | a commit on the base branch's first-parent history absorbed the branch's work |
| **stale** | not merged, and no activity during the configured interval; a prompt to review, not evidence of a merge |

Activity is the latest of a running process Runtime saw, the branch's last commit, and the last
agent session on the branch. The interval defaults to 7 days. Change it in Runtime's Settings under
**Worktrees**, or set `ROBOREPO_WORKTREE_STALE_DAYS` to a number from 1 to 365 to override the
setting. A detached worktree is named by its folder with **(detached)**.

The desktop app keeps spare worktrees under `.claude/worktrees/`, ready for its next sessions. Home
leaves out a worktree there that is detached, has no submodules, has no uncommitted or untracked
files Git reports, sits on a commit already in the default branch, has no process working in it,
and is not named by an open plan. An edit or new file Git reports, a commit, a branch, or a process
in the folder puts it back in the list.
Files Git ignores, such as `.env` or build output, are not checked: editing one leaves the
worktree hidden.

A merged row adds a note only when there is something to act on: the reason a guard keeps it (such
as **not in worktree folder**), or **removed on next pull** when the cleanup hook is installed. An
open plan and the day that cleanup waits after landing add no note.

**Stop Server** stops the dev servers listening from that worktree, as `/plan-close` does.
Cleanup and discard never count the process that runs them, or its parents, as a server: an agent
session can clean up the worktree it works in. Another agent session still listening there is never
stopped and keeps the worktree, along with any servers running in it: leave the worktree in that
session or close it, then try again. **Stop Server** stops the servers and leaves the session alone.
**Delete Worktree** previews the folder, local branch, unmerged commit subjects, tracked changes,
untracked and ignored files, and disposable generated directories. The confirmation warns when a
plan still uses the worktree or servers are running. Confirming permanently removes the displayed
worktree and local branch. No recovery copy is created; remote branches and PRs stay untouched.

A one-use receipt binds confirmation to the preview for 24 hours. Changes to files, the index,
branch tip, base, or checkout identity require a new preview and renewed confirmation. Changes
inside a recognized disposable directory do not invalidate consent. Servers stop only after checks
pass; another check after shutdown catches files written while stopping. Locks, submodules, nested
repos, unreadable entries, and the current/main checkout block deletion. **Refresh preview** shows
the current state after a refusal. There is one Delete action and a cancel/keep choice.

A merged row drops the Git warnings (behind, unpushed) shown for work in progress; the checkout
tooltip and worktree dropdown still carry them.

### Proven-safe cleanup

`roborepo git worktrees cleanup` previews candidates and reasons; `--apply` removes eligible
landed worktrees and local branches. `--plan <id>` limits cleanup to the closed plan's worktree and
verifies its recorded absorbing commit against local `main` (or `--base <branch>`). Without a plan,
landing uses `origin/HEAD` when available. `--remove <branch-or-name> --confirm --apply` also requires
proof of preservation; confirmation alone cannot discard unmerged commits.

Without `--plan` or `--remove`, cleanup is the automatic sweep of every linked worktree.

For one branch, [`roborepo delivery wrap-up`](roborepo-cli.md#guarded-feature-delivery) also removes the
remote branch. It accepts a merged pull request, work that reached the base without one of its own, and,
with `--closed`, a pull request [closed without merging](roborepo-cli.md#cleaning-up-a-closed-pull-request).
Agents run all three without asking you.

#### When the sweep runs

| Runs from | Limit | Landed branches with no worktree |
| --- | --- | --- |
| `roborepo delivery wrap-up`, after its own cleanup succeeds or finds nothing to do | None | Left alone |
| `roborepo delivery worktree`, just before it creates the new worktree | Starts no landing proof or removal after 3 seconds | Left alone |
| `roborepo git worktrees cleanup --apply`, and the `post-merge` hook | None | Deleted, except the base branch and one being rebased or bisected |

The two delivery commands print the result as one **Other worktrees** row:

```text
✓ Other worktrees: removed plans-close-case-study; kept 2 —
    git-github-02-pr-autofix: landed, waiting on /plan-close f0jwe76j (A post-merge check failed)
    portal-harness-setup-banners: never used, or already merged; to free it, run roborepo git worktrees discard-preview portal-harness-setup-banners --scope all
```

- **A day's wait.** The sweep keeps a worktree whose work landed less than 24 hours ago, because the
  session that did the work may still be open. It also keeps one created,
  switched to another branch, or committed to less than 24 hours ago. A removal you name
  (`--remove`, `--plan`, a wrap-up's own target, or a discard) does not wait.
- **The base branch.** A worktree that has `main`, `master`, or the repo's default branch checked out is
  always kept, and so is that branch when no worktree has it. The default branch is the one `origin/HEAD` names; without
  `origin/HEAD`, only `main` and `master` are kept. When Git cannot say which it is, cleanup removes no
  worktree or branch. Another long-lived branch, such as `develop`, is not: lock its worktree
  (`git worktree lock`) to keep it.
- **Fast-forwarded branches.** An unused branch fast-forwarded past a merge commit counts as landed, so
  its worktree is removed after the day's wait. The base holds every commit it had.
- **The time limit.** A proof or removal already started finishes, and
  [leftovers](#leftover-registrations-and-folders) are always tidied first. Worktrees checked longest ago go first, so later runs reach the rest. The row
  says how many it did not check; `roborepo git worktrees cleanup` checks them all.
- **Pull requests.** The sweep asks the Git host about branches that have not landed, and lists the ones
  that look forgotten: a pull request closed without merging, or one with no activity for the
  [stale interval](#worktree-states-and-cleanup) (7 days by default). A commit on the local branch counts
  as activity. It removes none of them. `roborepo delivery worktree` skips this, so creating a worktree
  never waits on the host. When the host cannot be read, the row says so.
- **Dev servers.** The sweep looks for running dev servers only when a worktree is about to be removed.
- **No worktree folder.** In a repo whose folder neither the plans config nor Home names, the sweep
  removes no worktree. The row lists what it would remove if one named the folder they sit in. It
  leaves out worktrees kept beside the main checkout, whose folder can never be the worktree folder.
- **No write access.** When a sandbox blocks a path the sweep must write, it changes nothing, and the
  row says so.

| A kept worktree | What frees it |
| --- | --- |
| Landed, but its plan is not closed | `/plan-close <id>`, or `/plan-review <id>` while the plan is still active |
| Named by an archived plan, with a branch checked out | `wrap-up --branch <branch> --closed` when its pull request was closed without merging; `discard-preview <name> --scope all --keep-branch` when it has no pull request or one still open. `/plan-archive` cleans up nothing when the pull request merged or `--closed` refuses |
| Holds no commits the base lacks | `discard-preview <name> --scope all` |
| Landed, with local files the base lacks | `discard-preview <name> --scope leftovers` |
| Its pull request is idle | Merging or closing the pull request, which the row links |
| Its pull request was closed without merging, and no open plan names it | `discard-preview <name> --scope all --keep-branch` |
| Holds other commits that have not landed | Finishing the work; the row only counts it |
| Has a submodule, holds another repo, or has files that cannot be read | Nothing here: a discard refuses it, and the row says why |
| Could not be checked, such as a repo with a Git filter configured | Nothing automatic; the row gives the reason |

#### Leftover registrations and folders

The sweep also tidies what Git has lost track of, in the worktree folder and `.claude/worktrees/`:

- **A registration whose folder is gone, or holds only empty folders,** is cleared, and its branch kept. The row says when that
  branch holds commits the base lacks. It is then a branch with no worktree, which the
  same `cleanup --apply` run deletes if it landed. A locked or detached registration stays, and so does one
  whose folder cannot be read, one an unfinished plan names, or one outside those two folders, which
  may be on an unplugged disk.
  When the folder was only moved within them, and not into another worktree, the row gives the `git worktree repair` command. Moved
  by hand to anywhere else, it looks deleted and is disconnected from Git; use `git worktree move`.
- **An unregistered folder that holds only empty folders** is deleted. An unregistered folder with any
  file is reported and kept whole, including empty folders inside it.

Removing a worktree deletes the empty folders left behind, including an empty `fix/` parent inside the
worktree folder. A file another program wrote there meanwhile is kept and named.

#### What cleanup requires

Cleanup never removes the main checkout, and the automatic sweep never removes the worktree it runs
from. A worktree named with `--remove` and `--confirm` may be that one: an agent session can clean up
its own merged worktree as its last step. The command moves to the main checkout before removing the
folder, and the shell that ran it is left in a deleted folder, so `cd` elsewhere afterward.

Automatic cleanup can remove worktrees without a plan. An active or review plan naming a
worktree keeps it protected. Cleanup requires an unlocked worktree beneath the configured worktree
folder and proof that committed, staged, and filesystem versions are preserved. The folder is the
repo's worktree folder (see [Where worktrees go](#where-worktrees-go)), but only when the plans
config or the folder confirmed in Home names it: the `~/.worktrees/<repo name>` fallback alone
never turns on automatic removal. Home neither proposes nor accepts a folder that holds the repo
itself, such as the parent of a checkout whose worktrees sit beside it: keep worktrees in a folder
of their own.
When the plans worktree can't be read, is missing a lifecycle folder, or holds an active or review
plan whose frontmatter names no worktree, automatic cleanup removes no worktree and clears no
registration, because it can't tell which worktrees active plans claim. It still deletes unregistered
folders that hold only empty folders, and `roborepo git worktrees cleanup --apply` still deletes landed
branches that have no worktree. The plans worktree itself is locked, never a cleanup candidate, and
never listed on Home. Proofs compare both local layers against one historical base commit,
within 500 first-parent commits and a 30-second budget. Unsupported Git behavior or unavailable
history keeps the worktree. No backup or snapshot is created.
Empty directories do not block cleanup once the worktree has landed. If the final inventory finds
a new file outside the recognized disposable artifacts below, cleanup keeps the worktree for
reassessment.

| Preservation result | Outcome | Next action |
| --- | --- | --- |
| `preserved` | Remove when guards pass | None |
| `remaining` | Keep worktree | Save valuable work or preview discard |
| `unknown` | Keep worktree | Inspect the reason or preview discard |

Recognized artifacts must be ignored real directories, have no tracked descendants, and contain
no `.git` entry at any depth. Symlinks within an artifact are removed without following them.

| Directory | Required shape |
| --- | --- |
| `node_modules`, `test-results` | Root, or a parent containing `package.json` |
| `.venv` | Contains `pyvenv.cfg` |
| `__pycache__` | Only `.pyc` and `.pyo` files |
| `*.egg-info` | Contains `PKG-INFO` |
| `build` | Parent contains a Python, Node, CMake, or Make project marker |

Harness session scratch is recognized too: the exact paths a harness declares as throwaway state it
writes into a worktree, such as Claude's `.claude/launch.json` and `.claude/.cc-writes`, when Git
ignores them, tracks nothing there, and the path is not a symlink. A repo that does not ignore them
sees them as untracked files, which keep the worktree. Other ignored files under `.claude/` stay
protected.

An unknown ignored file, an environment symlink, or a build directory without a project marker
stays protected. An ignored parent is searched for artifacts; the entire parent is never exempted.

### Explicit discard and partial cleanup

Preview exactly what would be lost before approving removal:

```sh
roborepo git worktrees discard-preview <branch-or-name> --scope all --json
roborepo git worktrees discard <branch-or-name> --receipt <receipt> --apply --json
```

The preview deletes nothing, so agents run it without a prompt; it prints the `discard` command
that applies its receipt. `discard` itself deletes, refuses without a receipt, and still prompts. When the
branch's pull request was closed without merging, the preview also prints the `wrap-up --closed` command,
which needs no prompt because it keeps everything recoverable.

Add `--keep-branch` to the preview to remove only the checkout: the receipt then leaves the branch and
its commits, and `git worktree add <path> <branch>` restores it. A detached worktree has no branch to
keep, so the preview refuses it. `discard` takes the choice from the receipt and refuses the flag.
`/plan-archive` uses this when you ask it to remove an archived plan's worktree and the plan has no
closed pull request; for a closed one it runs `wrap-up --closed` instead.

Use `--scope leftovers` to require landed committed work, or `--plan <id>` to select that scope
for a closed plan. `/plan-close` and `/quick-change-close` never discard: through
`roborepo delivery wrap-up` they move untracked leftovers to a scratch folder deleted 14 days
after its last change, and keep the worktree when tracked edits never reached the base. Discard
stays available as this manual command; durable plan closure stays committed either way.
Discard reads raw bytes without running Git filters, streams large files, and refuses incomplete
inventories after 120 seconds. Receipts store identities and digests, never file contents.

Stop editors and other writers before removal. RoboRepo's cleanup lock serializes cleanup commands;
it cannot prevent an external write after the final check. Permanent removal is not secure erasure
or immediate reclamation of unreachable Git objects.

If checkout removal succeeds but branch retirement fails, the result names this guarded retry:

```sh
roborepo git worktrees cleanup --remove <branch-or-name> --confirm --apply
```

The retry requires a recent transaction record, checkout absence, and an unchanged, unoccupied
branch. A moved branch or recreated checkout is kept. Intent-write failure prevents removal;
outcome-write failure reports the actual partial result. Records expire after seven days, after
which fresh assessment is required.

### Legacy recovery

Existing recovery refs remain available until separately reviewed. Cleanup reports
`legacyRecoveryPending` when they remain. Inventory them without changing them:

```sh
roborepo git worktrees legacy-recovery --json
roborepo git worktrees archives --json
roborepo git worktrees restore <archive-id-or-abandoned-ref> --destination <new-path> --apply --json
```

The inventory classifies exact ref/object pairs as preserved, unique, unknown, or invalid. Snapshot
proof covers committed, staged, and filesystem layers; a landed parent alone is insufficient.
Restore verifies every captured entry, including artifacts now considered disposable. Backup refs
restore as detached checkouts. A failed restore keeps the ref and reports an incomplete destination;
retry in a fresh folder.

After reviewing the inventory, apply its exact digest:

```sh
roborepo git worktrees legacy-recovery --approve <digest> --apply --json
```

Unique, uncertain, or invalid items stay unless explicitly named with repeated `--discard <ref>`
options in both preview and apply. If no base is available, inventory and explicit discard still
work, while preservation stays unknown. Changed inventory requires renewed review. Each deletion
checks the expected object and reports its own outcome. Deleting a proven-preserved ref also
verifies the base in the same Git transaction. Recovery refs are local, share the repo's storage,
and may retain sensitive content. Migration never forces Git object pruning.

With the plan-suite package enabled, `/plan-close` removes each story's worktree as its last step,
and Home does not offer the hook. With it disabled, a repository card with linked worktrees and no
hook shows **Automatic worktree cleanup is off** in its footer. **Turn on automatic cleanup**
confirms the worktree folder (proposed as the deepest folder holding the repository's worktrees,
outside `.claude/worktrees/`) and installs the hook; **Dismiss** hides the offer for that
repository. If another tool's `post-merge` hook is already installed, the dialog shows the line to
add to it. The hook runs for an agent's `git pull` only in a repo trusted with `roborepo git trust`;
a pull from your own terminal always runs it.

A hook installed before the plan-suite package is enabled keeps working: a worktree whose active or review
plan names it waits for `/plan-close`. A plan that does not name its worktree cannot protect
it, so if that branch lands the hook may remove the worktree first; the removal log keeps its tip.

`roborepo git worktrees hook install` enables automatic cleanup after a successful merge or pull
in that repository. It returns immediately and writes cleanup output to
`<state root>/worktree-cleanup/hook.log`. An existing foreign `post-merge` hook is left intact; the
installer prints a line to add to it. Use `roborepo git worktrees hook uninstall` to remove a hook
installed by RoboRepo. Fetches and pulls that are already up to date do not invoke the hook.

The installer writes `post-merge` into the directory Git runs hooks from:

| `core.hooksPath` | Hook location | Fires for merges and pulls in |
| --- | --- | --- |
| unset | `<common Git dir>/hooks/` | every checkout of the repository |
| absolute, in repository config | that directory | every checkout of the repository |
| relative, in repository config | that path under the main checkout | the main checkout only |
| relative, with the Git directory outside the main checkout (`--separate-git-dir`) | none; the installer refuses | — |
| set in one worktree's config | that path in that checkout | that checkout only |
| set in global or system config | none; the installer refuses | — |

Git resolves a relative `core.hooksPath` inside the working tree that runs the hook, so a linked
worktree looks for its own copy and never finds the one in the main checkout. The installer says so
when it installs. Cleanup covers every worktree of the repository whichever checkout triggers it,
so pulling `main` in the main checkout is enough. A shared global hooks directory would run this
repository's cleanup for every repository, so the installer prints the reason and writes nothing.

The hook records absolute paths to `node` and to the CLI that installed it, because Git clients run
hooks with their own `PATH`. Install it from the main checkout or an installed `roborepo`: the
installer refuses a CLI inside one of the repository's linked worktrees, since cleanup removes that
worktree once it lands. After moving or upgrading `node`, run the install again to record the new
path; until then each run logs its failure to `hook.log`.

The removal log is `<state root>/worktree-cleanup/removals.jsonl`, bounded to 30 days and 2 MiB.
Transaction records live under `worktree-cleanup/transactions/`, bounded to seven days and 5 MiB.
The log records outcomes, not permission to delete or recover work.
When each worktree's landing was last checked is kept under `worktree-cleanup/landing-proofs/`, bounded
to 30 days and 1 MiB; losing it only changes which worktrees the next time-limited sweep checks first.

Cards with more than five checkouts put the additional rows in an expandable section. An open
section and a focused control are not rebuilt during polling, so keyboard position and expanded
state remain stable.

## Repository detail

Select a repository name or its **Details** link to open `/repositories/<urlKey>`. The URL is
bookmarkable and browser Back/Forward navigation works normally. The detail page includes:

- browser-safe identity and discovery provenance;
- all known checkouts, Git state, and promoted application links;
- repository-level Git warnings;
- backlog, ready, active, and review plan counts, and plans changed in the last seven days;
- the current Agents availability state;
- links to the full Runtime, Plans, and Agents pages.

Those domain links are currently unscoped. Repository-scoped domain navigation can be added without
changing the detail URL or its stable `urlKey`.

An unknown or hidden key renders an explicit unavailable page and the overview API returns 404.

## Status and freshness

Runtime and Plans refresh independently. Each domain therefore carries its own status:

| Status | Meaning |
| --- | --- |
| `available` | Cached data is present. |
| `partial` | Data is present, but coverage or collection was incomplete. |
| `stale` | The latest refresh failed and last-known data is retained. |
| `unavailable` | No usable data is currently cached for that domain. |

One unavailable domain does not remove the repository or block the other sections. Home and detail
poll cached summaries every ten seconds; those polls do not start Runtime discovery or a
Plans scan.

## Privacy boundary

Repository identity is path-free. Repository ids, summaries, browser keys, and URLs never contain an
absolute path, so they mean the same thing on every machine and are safe to paste into a chat or an
issue. A repository with no Git remote gets an opaque `local:` id derived from its path rather than
the path itself.

Checkout paths are machine-local facts, and the browser receives them only as checkout details and
as source paths in the Manage repositories dialog. The
Home payload includes each known checkout's path for its tooltip and copy button. It is never used
as identity and never appears in a URL. The portal listens on `127.0.0.1` only and answers only
requests addressed to a loopback host name, so the payload is served to this machine's browser and
not to other websites open in it.

Repository pages receive an allowlisted payload: the display name, stable browser key, lifecycle,
branch and worktree identity, selected Git facts, checkout paths as above, and the promoted
application's origin and Runtime key, which Home uses to discover that application's routes. A
linked worktree's identity is its Git administrative name, which contains no path. The payload does
not include:

- absolute paths in repository ids, browser keys, or URLs;
- the canonical internal repository id in the URL;
- Runtime keys for anything other than a checkout's promoted application;
- secondary ports, PIDs, container ids, or Compose internals;
- telemetry prompts or transcript content.

The browser key is allocated once and remains stable if the repository display name changes.

Configured source paths reach the browser only through the `/api/repositories/sources` routes, which
the Manage repositories dialog reads, and are shown there with your home folder written as `~`.
Every other payload refers to a source by its opaque id or label.

## Registry compatibility

The registry uses schema version 3, which records each source's evidence separately. When RoboRepo
first encounters an older registry (version 1 or 2), it replaces it with a fresh version 3 file. It
does not migrate or back up the old file. Sources repopulate repository facts, but earlier pins,
ignored/restored choices, aliases, timestamps, local-root ownership, and allocated browser keys are
discarded. Browser keys are allocated from display names, so most return unchanged. Plans folders
configured before repository sources existed are not carried over; add them again under **Manage
repositories**.

An unknown future schema version is rejected instead of being overwritten.

Repository sources are stored beside the registry in `~/.roborepo/repositories/sources.json`. A
malformed file is set aside as `sources.json.invalid-<timestamp>`, sources reset to their defaults,
and the dialog says so.
