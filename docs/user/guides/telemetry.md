# Tokens page user guide

The **Tokens** page (`/tokens`) is a list of problems in how you use your agents, one card each:
what is wrong, how to fix it, a prompt to hand the fix to an agent, and the evidence. Everything
behind the cards sits in one collapsed **All data** section. This guide explains what each number means and how far it can
be trusted. The page's info icons open the matching section.

## Before you start

Telemetry is opt-in and stays on your machine. Start the portal and choose **Tokens**:

```sh
roborepo web
```

If the page asks you to turn on telemetry, enable it and run a session in an installed agent
harness. Until the first capture arrives, the page may show a **simulated tracking report** built
from sample data. Recording changes requires live telemetry.

A typical visit: read the first card, select **Copy agent prompt** and paste it into an agent
session, make the change, and select **Mark as tried**. The card shows **Trying** while sessions after
the change are collected, then leaves the list when it worked, or comes back with a note saying how
the attempt went.

## The Tokens page

The top line is the report's token total, its dates and its session count; hover the count for how
many sessions have token data and how many events they hold. With no card to show, the list says
"Nothing to fix right now."

Every action the page knows has one status. **To do** and **Trying** actions are cards, largest
first; the rest need nothing from you now, so they share one quiet line under the cards:

| Status | An action has it when | Shown as |
| --- | --- | --- |
| **Trying** | You marked it as tried and the change is still collecting sessions | A card saying, for example, "Trying · Collecting: 4 of 10 sessions since the change" |
| **Not measured yet** | Its rule lacks the data it needs, such as a measurement added after your older sessions | Quiet line, with the reason on hover |
| **To do** | Its tokens at stake are 1% or more of the report's tokens | A card |
| **Done** | It is below 1% and the last change you marked for it worked | Quiet line, under **Worked**, with the change's date on hover |
| **Checked, nothing to do** | It is below 1% | Quiet line, under **Fine** |
| **Hidden** | You chose **Not for me** on it in this browser | Quiet line, each with **Show** |

The groups are tested in that order, first match wins: an action still collecting sessions stays in
**Trying** whatever its size. **Hidden** comes before all of them: a hidden action stays hidden
whatever its status, and **Show** returns it to the group its status puts it in. Every status is worked out again from your sessions and marked changes
each time the report refreshes, so an action that grows back to 1% returns to **To do**.

**Tokens at stake** is the tokens a change could plausibly remove. It is an upper estimate of what
the pattern cost, not a promised saving.

| Card (the problem) | Tokens at stake | Judged by |
| --- | --- | --- |
| **Steps get expensive as sessions run long** | For each session that costs more per tool call than your typical (median) session: its tool calls times the amount above typical | Tokens per tool call |
| **Startup context is re-read on every call** | Each session's startup context multiplied by its model calls | Startup context |
| **Large tool output fills context** | The size of the spikes that followed a tool result measured as oversized | Spikes |
| **Files are read whole or more than once** | The tokens flagged for large or repeated document reads | Read warnings |
| **Commands repeat with the same result** | The tokens spent on every repeat after the first, when a session ran the same command or read the same file 8 or more times in a row | Loops |
| **The full test suite reruns with no edit in between** | The tokens spent on full test-suite runs with no edit since the run before | Full-suite reruns without an edit |
| **A failing test suite is rerun unchanged** | The tokens spent rerunning a full suite that failed again with the same failure | Full-suite reruns on an unchanged failure |

A session whose tool-call count cannot be trusted is left out of the first action. The estimates can
overlap, so do not add them together: the waste ledger counts a turn once among reads, repeated
commands, test runs and failing reruns, but the first three actions are sized on their own. A
failing rerun counts only after a full suite already failed earlier in the same session.

### A card

Every card has the same parts, top to bottom:

- **The problem**, and for an action its share of all tokens and its tokens at stake.
- **Fix**: how to resolve it, in one sentence.
- **Copy agent prompt**; for an action, **Mark as tried** and **Not for me**. A card in **Trying**
  shows how many sessions it has collected instead of **Mark as tried**; one tried before says how
  that went, such as "Tried Dec 3: no clear change".
- **Evidence**, closed: the numbers behind the problem, the sessions behind it, largest first, at most
  five, each opening [Session details](#session-details), and any [finding](#findings) about the
  same action. The startup card lists [what loads at startup](#what-loads-at-startup), each linking
  to the Agents page.

**Mark as tried** records the change at once, with the action's title, the repo the page is showing,
and what to watch. It records which action you tried, so the report can judge it: by the action's
measure where it has one, otherwise by the problems it watches. To change what was recorded, use
**Edit** under [Recorded changes](#recorded-changes), which also says how each verdict is reached.
**Not for me** hides the card in this browser only.

### Copy agent prompt

**Copy agent prompt** copies that card's problem, evidence, fix and, for an action, the steps to take,
then where your tokens go for context, and asks the agent what exactly to edit and how to check that
it helped.

With a repo selected in **Viewing**, the prompt covers that repo only. It names the repo, sets the
repo's sessions, tokens, median session and re-read share beside the figures for all repos, and
asks the agent to list changes inside the repo (its instruction files, project skills, scripts and
tests) apart from changes to your global setup. The all-repos figures are fetched when you copy, so
copying can take a moment; if they cannot be loaded, the prompt says so and leaves out the
comparison. With **Activity outside listed repos** selected, the prompt says so and has no repo to
change.

## All data

Closed until you open it, with every part inside it shown at once: a provider's rate limit when your
captures report one, [Recorded changes](#recorded-changes), the
[comparison cards](#do-problems-follow-a-condition), tool cost by group, and every table behind the
cards.

## Recorded changes

Every change you marked, newest first, with **+ Mark a change** to record one by hand: a change you
are making now, or one you made earlier. The change's effective time splits sessions into before and
after. Sessions that were running at that time are left out, and the verdict names how many. **Edit
change** corrects a record and keeps its history.

A change is judged one of two ways:

- **By a measure**, when it was marked from an action that has one: the measure's typical value in
  the sessions before the change against the sessions after it.
- **By problems**, for each problem it watches (spikes, loops or read warnings): the share of
  sessions with the problem before against after. Two small bars show the two shares.

Each verdict reads:

| Verdict | Meaning |
| --- | --- |
| **Collecting: N of 10 sessions since the change** | Fewer than 10 sessions after the change. Waiting resolves it. |
| **Worked** | The measure or problem share fell by 20% or more. |
| **No clear change** | It moved by less than 20%. The 20% line is a display threshold, not a significance test. |
| **Got worse** | It rose by 20% or more. |
| **Can't judge**, with a reason | More sessions after the change will not settle it: fewer than 10 sessions before it, no session in the change's scope, or too few sessions with the problem before it. |

A problem that disappears completely after the change still reads **Worked** once at least 3
sessions had it before: zero afterward is a result, not missing evidence. Every verdict is an
association: tasks differ before and after, so it is a reason to keep a change, not proof that it
caused the difference.

Loops and spikes are counted by the rules under [Findings](#findings) on both sides of every
comparison. A result you saw before those rules were corrected was computed under the older ones and
may read differently now.

## Do problems follow a condition?

One card per kind of condition: repos, and packages and skills. A package and a skill it ships
usually cover the same sessions, so they share one **Packages and skills** card and each name
appears once. Each card compares the share of sessions with a problem (spikes, loops or read
warnings) when the condition is present against the share when it is absent:

| Sessions | Affected | Rate |
| --- | --- | --- |
| With the condition | 3 of 12 | 25% |
| Without the condition | 9 of 12 | 75% |

That card reads **67% fewer** with the condition: `(25% − 75%) / 75%`. Sessions whose context is
unknown belong to neither side.

| What you see | What it means |
| --- | --- |
| **Cheaper** or **More expensive** | Fewer or more problem sessions with the condition than without. Shown only when both sides have at least 10 sessions and 3 affected sessions, and the rates differ by 20% or more of the rate without the condition. |
| **More evidence needed** | Too small to tell. It does not mean "no difference." |
| **No clear difference** | The rates are within 20% of each other. |
| **A comparison group is missing** | One side has no sessions with known context. Collect sessions with and without the condition. |
| **Full outcomes** | The raw rates and counts behind every card. |

Keep in mind when reading cards:

- **Cards overlap.** One session counts toward its repo and every package it had, so do not add
  cards together.
- **It is an association.** Tasks differ between the two sides, so a card cannot show that the
  condition caused the difference. A card never tells you to turn something off.
- **Missing history stays missing.** If a condition is unknown for past sessions, more sessions
  will not fill it in; only new captures can.

## Findings

A finding is a pattern the report found beyond the ranked actions. It is a card of its own, in the
same shape, without a size, **Mark as tried** or **Not for me**; a finding about an action that has
a card joins that card's evidence instead. A pattern that recommends nothing is not shown.

| Finding | Shown when | Evidence |
| --- | --- | --- |
| **Spikes** | The report has spikes | Each session's largest spike, explained (see [What a spike is](#what-a-spike-is)), with a link to open the session |
| **Tool loops** | A command or file read repeated 8 or more times in a row | Each loop and its session |
| **Document reads** | Large or repeated document reads were flagged | The reads, grouped by kind |
| **A dominant tool group** | One tool group takes 40% or more of measured tool tokens. Every group's figures are in All data either way | Each group's share, and its heaviest tools |
| **Startup** | A package loads at startup | [What loads at startup](#what-loads-at-startup) |

The spikes card names a fix when most spikes share a measured cause; otherwise it says to open the
largest. Three rules decide what the findings, and the actions built on them, count:

- **A spike** is a turn that added far more tokens than your turns usually do. Its cause is named
  only when the tool result's size was recorded; otherwise the page does not guess from which tool
  happened to run.
- **A loop** is the same shell command run again, or the same file read again. Ten different shell
  commands in a row are ordinary work, not a loop, and so are ten edits to one file: each edit asks
  for something different. A call that recorded neither a command nor a file never counts.
- **A session's total** adds up every agent that reported under it. A subagent keeps its own running
  total, and switching between a parent and its subagent is never read as new usage.

The tool-group finding states the share of all tokens that measured tool results cover. That share
is usually small: most tokens are re-read context, which no single tool result explains.

### What a spike is

A spike is a turn whose token count grew far more than your usual turn: at least your average growth
plus twice its usual spread, and never less than 50,000 tokens. Most of that growth is context the
agent re-reads on every model call, so long, context-heavy work produces spikes naturally. A spike
means "unusual for you", not "something went wrong". Its cause is named only when the size of the
tool result before it was recorded: one large result (a file, a command's output, an MCP result), or
context that grew over many turns.

Each spike in the finding reads as one sentence: how many model calls the step took, how much
context each re-read, what was new, and what the tool before it returned. For example: "19 model
calls, each re-reading about 130k tokens of context, plus 110k new and 20k output. Just before it,
Bash returned 38,000 characters." A thin bar shows the same split. Captures from before calls were
counted show the split alone.

Loop and spike figures seen before these rules changed were computed differently: a loop was any one
tool used 8 times in a row, and a session with subagents could show false spikes. Expect both counts
to drop; that is the correction, not lost data.

The rest of All data keeps every table: [Compare setups](#compare-setups),
[Flagged tokens](#flagged-tokens), recent problem sessions,
[What happened, in order](#what-happened-in-order), when problems happened, and the top lists,
sessions and data quality.

## Compare setups

One row for each harness and model, with its sessions, the median tokens per session, and tokens
per tool call.

| What you see | What it means |
| --- | --- |
| A figure | The setup has at least 10 sessions with token data. |
| **More evidence needed** and a count | Fewer than 10 sessions. A median over so few would mislead, so only the count is shown. |
| **Unknown** tokens per tool call | No session in the row has a tool-call count to divide by: either it recorded no tool calls, or it mixed several agents in captures recorded before agents were counted separately, so its count cannot be trusted. |

A session that used more than one model is counted under its harness but under no model, so the
model rows can add up to fewer sessions than their harness row.

Read the table as an association. Setups do different work: a harness used for long refactors will
show more tokens per session than one used for quick questions, whichever is more efficient.
Tokens per tool call narrows that gap but does not close it, so the table never ranks setups.

## What loads at startup

What a session loads before any work, largest first.

| Row | Source |
| --- | --- |
| **measured at start** | The median startup context from your own sessions. Use it as the total the estimates should roughly add up to. |
| A package and `~` tokens | The estimate the **Agents** page shows for that package's rules and skill listings. Select the row to open **Agents**, where the package can be turned off. |
| **MCP servers** | Servers your sessions called. Their tool definitions load at startup too, but are not sized, so they are listed by name only. |

## Flagged tokens

Tokens spent on turns the page recognizes as avoidable, by category, for the last seven days and
for the whole report. When several categories flag the same turn, the turn counts once, under the
largest, so the categories add up. Avoidable tokens outside these patterns are not counted.

| Category | Flags |
| --- | --- |
| **Repeated commands** | Every repeat of the same shell command or file read after the first |
| **Large or repeated reads** | Large or repeated document reads |
| **Spike excess** | Tokens above the spike threshold in a single turn |
| **Redundant full-suite runs** | Full-suite runs with no edit since the run before |
| **Failing reruns** | Full-suite runs that failed again with the same failure as the failing run before |

## Session details

| Item | What it tells you |
| --- | --- |
| **Next step** | The suggested action from this session's findings. |
| **Configuration** | Packages marked **configured** and skills marked **available** were present in configuration. That does not prove the session used them. |
| **Observation unit** | A session with a problem counts once in each problem rate, however many times the problem occurred. |
| **Coverage** | Which context was captured. A dimension marked **unknown** leaves this session out of comparisons for that dimension. |
| **Heaviest turns** | Shown only while the session transcript is still available. Captured findings show either way. |

## What happened, in order

The ledger lists observed problems and changes, newest first.

| Icon | Row | Dated at | Select it to |
| --- | --- | --- | --- |
| ↗ ↻ ! | A spike, loop, or read warning | When the problem was observed | Open the session |
| ✎ | A change you marked | The change's effective time | Jump to its verdict under **Recorded changes** |
| ⇣ | A package configuration change | When a session first saw it, not when the file was edited | Open the first session that saw it |

Skills-only changes and edits to a resource's content without a configuration change are not
detected. Events at the same moment are shown in a fixed order, but that order does not establish
which came first; an event tied with a change's time is left out of that change's comparison.

## Terminal view

`roborepo telemetry report` prints the list of changes first, each with its status and the page's
wording. It ranks them all by tokens at stake instead of grouping them, so a Trying change can come
before a To do one. The condition evidence is also available as structured output:

```sh
roborepo telemetry report --conditions
```

See the [Telemetry Service Reference](../reference/telemetry.md) for capture, retention, schemas,
and CLI details.

## Independent check

To confirm that the report's calculations hold for your own telemetry, run:

```sh
roborepo telemetry oracle
```

It recomputes selected analytics with a separate, deliberately simple implementation over the same
local evidence and compares the two. The checked calculations are harness-scoped sessions, mirrored
operation deduplication, condition comparisons, change boundaries and exclusions, evidence gates,
per-call regression, per-agent token growth behind spikes, and harness-local loop detection. Add
`--json` for a machine-readable result.

| Status | Exit code | Meaning |
| --- | ---: | --- |
| **Passed** | 0 | Both implementations agree, and every required row could be interpreted independently. |
| **Failed** | 1 | The two implementations disagree on at least one checked calculation. |
| **Partial** | 2 | Checked values agree, but some evidence could not be interpreted independently. |
| **Unavailable** | 2 | There is no evidence (`Evidence: 0 events`), the evidence includes shapes the check cannot interpret (named on the `Issues:` line), or the evidence could not be read (named on the `Error:` line). |

Exit code 2 means the check was inconclusive: it neither passed nor found a disagreement.

The check does not prove that capture is complete, verify every number on the page, or show that a
condition caused an outcome. Its output contains only aggregate counts, coverage categories, and the
names of fields that differ: never raw events, prompts, file paths, or command output. The same
comparison runs in CI against fixed sample data, so a disagreement on your machine points at
evidence the sample data does not cover.
