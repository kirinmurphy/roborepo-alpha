# Tokens page user guide

The **Tokens** page (`/tokens`) answers four questions in order: where your tokens go, what to
change first, which part of your setup goes with problems, and whether a change you made helped. Everything else sits in one collapsed
**Explore** section. This guide explains what each number means and how far it can be trusted. Each
section below matches a section of the page, and the page's info icons open the matching section.

## Before you start

Telemetry is opt-in and stays on your machine. Start the portal and choose **Tokens**:

```sh
roborepo web
```

If the page asks you to turn on telemetry, enable it and run a session in an installed agent
harness. Until the first capture arrives, the page may show a **simulated tracking report** built
from sample data. Recording changes requires live telemetry.

A typical visit: read **Where your tokens go**, pick a change under **Do next** or
**What goes with problems**, make it, and select **Mark as tried**. Later sessions show under
**Did your change work** whether problems became less frequent. **Copy agent prompt**, under the
**Do next** actions, copies the first three sections as text you can paste into an agent session.

## Where your tokens go

The bar splits every token in the report three ways:

| Part | What it is | What changes it |
| --- | --- | --- |
| **Re-read context** | The conversation so far, read again from the provider's cache on each model call | Shorter sessions, and less loaded at startup |
| **New context** | Input the model had not seen before: your prompts, tool results, and anything written to the cache | Smaller tool output and narrower reads |
| **Output** | What the model wrote | Usually the smallest part |

A model call is one request from the harness to the model. A session makes one for each step of
work, and every call re-reads the whole conversation, which is why re-read context usually
dominates.

| Figure | Meaning |
| --- | --- |
| **Tokens this week** | Tokens spent in the seven days before the latest capture, with the report's total under it. |
| **Held by the 20 largest sessions** | The share of all tokens spent in the 20 largest sessions, with the median session's total. A high share means a few long sessions account for most of your use. With 20 sessions or fewer the figure shows the median session alone. |
| **Median startup context** | The size of a session's first model call: rules, skill listings and tool definitions, before any work. A session is left out when its start was not captured with this measurement (it began before the measurement existed, or its early records are gone), and the figure says how many. |

The page reports tokens, not money: prices differ by provider and plan.

### Older Claude Code sessions read about twice too high

Claude Code writes one model response as several transcript entries, each repeating the
response's token usage. Captures recorded before RoboRepo counted each response once added that
usage for every entry, so those sessions report about twice their real tokens. Their stored
records cannot be corrected exactly, because the ratio differs from session to session.

While the report holds such sessions, a line under the figures says how many and how many tokens
they account for. They stay in the totals and the actions, which therefore run high. They are left
out of [Compare setups](#compare-setups), and a spike comparison under
[Did your change work](#did-your-change-work) carries a warning. The line goes away once those
sessions leave the spool. Codex sessions were never affected.

## Do next

Up to three changes, ranked by **tokens at stake**: the tokens each change could plausibly remove.
It is an upper estimate of what the pattern cost, not a promised saving. A change that could remove
less than 1% of the report's tokens is not shown, so a quiet report can list fewer than three.

| Action | Shown when | Tokens at stake |
| --- | --- | --- |
| **Split or compact long sessions** | The 20 largest sessions hold more than half of all tokens, and the report has more than 20 sessions | What those sessions spent beyond the median session's total |
| **Trim what loads every call** | Startup context has been measured | Each session's startup context multiplied by its model calls |
| **Bound large tool output** | A spike followed a tool result measured as oversized | The size of those spikes |
| **Narrow large or repeated reads** | Large or repeated document reads were flagged | The tokens flagged for those reads |
| **Stop repeated commands** | A session ran the same shell command, or read the same file, 8 or more times in a row | The tokens spent on every repeat after the first |
| **Avoid redundant full-suite runs** | The full test suite ran again with no edit since the run before | The tokens spent on those runs |

**Trim what loads every call** opens to show [what loads at startup](#what-loads-at-startup).

**Mark as tried** opens the change form with the action's title, the repo the page is showing, and
the problem to watch already filled in. Saving it starts a comparison under
[Did your change work](#did-your-change-work). **Trim what loads every call** has no problem to
watch: the change is recorded, and its effect shows in **Median startup context** instead.

### Copy agent prompt

**Copy agent prompt**, under the actions, copies where your tokens go, these actions, and
[what goes with problems](#what-goes-with-problems) as text, and asks the agent what exactly to
edit and how to check that it helped.

With a repo selected in **Viewing**, the prompt covers that repo only. It names the repo, sets the
repo's sessions, tokens, median session and re-read share beside the figures for all repos, and
asks the agent to list changes inside the repo (its instruction files, project skills, scripts and
tests) apart from changes to your global setup. The all-repos figures are fetched when you copy, so
copying can take a moment; if they cannot be loaded, the prompt says so and leaves out the
comparison. With **Activity outside listed repos** selected, the prompt says so and has no repo to
change.

## What goes with problems

The packages, skills, repos, harnesses and models whose sessions had clearly more or fewer problems
(spikes, loops or read warnings) than sessions without them. Each row shows the counts it rests on:
"3 of 68 sessions with it · 3 of 142 without" means 3 of the 68 sessions that had the condition had
the problem, against 3 of the 142 that did not.

A row appears only when the comparison has at least 10 sessions on each side, at least 3 sessions
with the problem on each side, and rates more than 20% apart. Up to three rows that go with more
problems lead, largest difference first. Each names a change to try:

| Condition | Change to try |
| --- | --- |
| Package or skill | Turn it off for a week |
| Repo | Review what the repo loads: its instruction files and project skills |
| Harness or model | Run similar tasks in another harness, or on another model |

**Mark as tried** opens the change form with that change, the problem to watch and, for a repo, the
repo filled in, so [Did your change work](#did-your-change-work) can judge it. Up to three
conditions that go with fewer problems follow on one line; hover one for its counts.

A package and a skill with the same name show once, as the package. When nothing clears the rules,
the section says how many comparisons still need sessions. The raw counts for repos, packages and
skills are under [Do problems follow a condition?](#do-problems-follow-a-condition); harness and
model comparisons have no counts view of their own.

Read each row as an association: sessions with and without a condition do different work. Small
counts like 3 against 3 are a reason to try a change and watch it, not proof of a cause. While the
report holds Claude Code sessions recorded before each response was counted once, each spike row is
marked **spike counts run high**, and a line under the rows says why: those sessions' token jumps
read about twice as large. The copied prompt carries the same mark.

## Did your change work

Select **+ Mark a change** when you change your setup, record a change you made earlier, or use
**Mark as tried** on an action. The change's effective time splits sessions into before and after.
Sessions that span that time are left out. Redundant full-suite runs can be watched but never
compared, because their evidence covers the whole report. **Edit change** corrects a record and
keeps its history.

Spikes are measured in tokens. While the report holds Claude Code sessions recorded before each
response was counted once, their token jumps read about twice as large, so a spike comparison
carries a warning: a drop across that point can come from the counting fix rather than your change.

Each watched problem moves through these states:

| State | Meaning |
| --- | --- |
| **Recorded** | Saved; no sessions in its scope yet. |
| **Collecting** | Needs more sessions before or after the change. |
| **Comparison available** | Both sides have enough sessions to compare. |
| **Can't compare fairly** | The scope or timing evidence is not enough for a fair split. |

Once a comparison is available, the card reads:

| Result | Meaning |
| --- | --- |
| **Early signal** | The rates moved, but the evidence is still too small for a percentage. |
| **No clear change** | The after rate is within 20% of the before rate. |
| **Fewer** or **More** … after | The rate moved by 20% or more. This is an association: a reason to look closer, not proof that the change caused it. |

Loops and spikes are counted by the rules under
[Tools, spikes and loops](#tools-spikes-and-loops) on both sides of every comparison. A result you
saw before those rules were corrected was computed under the older ones and may read differently
now.

## Explore

Closed until you open it. It holds the detail behind the four sections above; the headings from
here to [What happened, in order](#what-happened-in-order) are the ones inside it.

## Compare setups

One row for each harness and model, with its sessions, the median tokens per session, and tokens
per tool call.

| What you see | What it means |
| --- | --- |
| A figure | The setup has at least 10 sessions with token data. |
| **More evidence needed** and a count | Fewer than 10 sessions. A median over so few would mislead, so only the count is shown. |
| **Unknown** tokens per tool call | Every session in the row mixed several agents in captures recorded before agents were counted separately, so their tool-call counts cannot be trusted. |

A session that used more than one model is counted under its harness but under no model, so the
model rows can add up to fewer sessions than their harness row.

Claude Code sessions recorded before each model response was counted once are left out, and a line
under the table says how many (see
[Older Claude Code sessions read about twice too high](#older-claude-code-sessions-read-about-twice-too-high)).
Until enough new sessions are recorded, a Claude Code row may show **More evidence needed**.

Read the table as an association. Setups do different work: a harness used for long refactors will
show more tokens per session than one used for quick questions, whichever is more efficient.
Tokens per tool call narrows that gap but does not close it, so the table never ranks setups.

## What loads at startup

What a session loads before any work, largest first.

| Row | Source |
| --- | --- |
| A package and `~` tokens | The estimate the **Agents** page shows for that package's rules and skill listings. Select the row to open **Agents**, where the package can be turned off. |
| **Measured** | The median startup context from your own sessions. Use it as the total the estimates should roughly add up to. |
| **MCP servers in use** | Servers your sessions called. Their tool definitions load at startup too, but are not sized, so they are listed by name only. |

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

## Tools, spikes and loops

| Panel | Shows |
| --- | --- |
| **What made tokens jump** | Spikes grouped by cause. The badge counts spikes. |
| **Which tools are spike-prone** | Tool groups that appear in spike turns more often than in normal turns. |
| **Tools that got stuck** | Loops: one command, or one file read, repeated 8 or more times in a row. |
| **Context bloat from reads** | Large or repeated document reads, grouped by type. |
| **Which tool groups cost the most?** | Each tool group's share of measured tool results. |
| **Recent problem sessions** | One row per session with a spike, loop or read warning. |

Three rules decide what these panels count:

- **A spike** is a turn that added far more tokens than your turns usually do. Its cause is named
  only when the tool result's size was recorded. **Cause not measured** means it was not, so the
  page does not guess from which tool happened to run.
- **A loop** is the same shell command run again, or the same file read again. Ten different shell
  commands in a row are ordinary work, not a loop, and so are ten edits to one file: each edit asks
  for something different. A call that recorded neither a command nor a file never counts.
- **A session's total** adds up every agent that reported under it. A subagent keeps its own running
  total, and switching between a parent and its subagent is never read as new usage.

Loop counts fell sharply when the same-command rule replaced a rule that only compared tool names.
The lower count is the corrected one.

The two tool tables state the share of all tokens that measured tool results cover. That share is
usually small: most tokens are re-read context, which no single tool result explains.

## Session details

| Item | What it tells you |
| --- | --- |
| **Next step** | The suggested action from this session's findings. |
| **Configuration** | Packages marked **configured** and skills marked **available** were present in configuration. That does not prove the session used them. |
| **Observation unit** | A session with a problem counts once in each problem rate, however many times the problem occurred. |
| **Coverage** | Which context was captured. A dimension marked **unknown** leaves this session out of comparisons for that dimension. |
| **Heaviest turns** | Shown only while the session transcript is still available. Captured findings show either way. |

## Do problems follow a condition?

A condition is a repo, configured package, or available skill; harnesses and models are
compared under [Compare setups](#compare-setups). The comparisons here with a clear difference, from
every dimension, also lead [What goes with problems](#what-goes-with-problems). A package and a skill it ships usually cover the
same sessions, so they share one **Packages and skills** card and each name appears once. Each card
compares the share of sessions with a problem when the condition is present against the share when
it is absent:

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
| **No clear difference** | The rates are within 20% of each other. The 20% line is a display threshold, not a significance test. |
| **A comparison group is missing** | One side has no sessions with known context. Collect sessions with and without the condition. |
| **Full outcomes** | The raw rates and counts behind every card. |

Keep in mind when reading cards:

- **Cards overlap.** One session counts toward its repo and every package it had, so do not add
  cards together.
- **It is an association.** Tasks differ between the two sides, so a card cannot show that the
  condition caused the difference.
- **Missing history stays missing.** If a condition is unknown for past sessions, more sessions
  will not fill it in; only new captures can.

## What happened, in order

The ledger lists observed problems and changes, newest first.

| Icon | Row | Dated at | Select it to |
| --- | --- | --- | --- |
| ↗ ↻ ! | A spike, loop, or read warning | When the problem was observed | Open the session |
| ✎ | A change you marked | The change's effective time | Jump to its comparison under **Did your change work** |
| ⇣ | A package configuration change | When a session first saw it, not when the file was edited | Open the first session that saw it |

Skills-only changes and edits to a resource's content without a configuration change are not
detected. Events at the same moment are shown in a fixed order, but that order does not establish
which came first; an event tied with a change's time is left out of that change's comparison.

## Terminal view

`roborepo telemetry report` prints the **Do next** list first, in the same order and wording as
the page. The condition evidence is also available as structured output:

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
