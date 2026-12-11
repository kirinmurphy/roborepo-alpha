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

A typical visit: read **Where your tokens go**, pick a change under **Do next**, or open the sessions
behind a row under **Do problems follow a condition?**, make the change, and select **Mark as tried**. Later sessions show under
**Did your change work** whether problems became less frequent. **Copy agent prompt**, under the
**Do next** actions, copies the first three sections as text you can paste into an agent session.

## Where your tokens go

A chart of your tokens over time, each bar split three ways:

| Part | What it is | What changes it |
| --- | --- | --- |
| **Re-read context** | The conversation so far, read again from the provider's cache on each model call | Shorter sessions, and less loaded at startup |
| **New context** | Input the model had not seen before: your prompts, tool results, and anything written to the cache | Smaller tool output and narrower reads |
| **Output** | What the model wrote | Usually the smallest part |

Loop and spike figures seen before these rules changed were computed differently: a loop was any one
tool used 8 times in a row, and a session with subagents could show false spikes. Expect both counts
to drop; that is the correction, not lost data.

A model call is one request from the harness to the model. A session makes one for each step of
work, and every call re-reads the whole conversation, which is why re-read context usually
dominates.

| Control | What it does |
| --- | --- |
| **24h**, **7d**, **30d**, **All** | The time range, ending at the latest capture. |
| **Step** | One bar per hour, day or week. **Auto** picks hours for a day or two, days up to two months, then weeks. A step that would draw more than 120 bars is not offered. |
| A blue flag | A change you marked under [Did your change work](#did-your-change-work). |
| A gray flag | A day the report saw your configured packages change. Several sessions that saw the same change share one flag. |

Select a flag to zoom to the 24 hours around it, one bar per hour, so a change made in the
afternoon is judged by the hours around it rather than its whole week. **Show the whole range**
goes back. Hover a bar for its total, its split and how many sessions it covers. The shares under
the chart are for the range shown.

| Figure | Meaning |
| --- | --- |
| **Tokens this week** | Tokens spent in the seven days before the latest capture, with the report's total under it. |
| **Held by the 20 largest sessions** | The share of all tokens spent in the 20 largest sessions, with the median session's total. A high share means a few long sessions account for most of your use. With 20 sessions or fewer the figure shows the median session alone. |
| **Median startup context** | The size of a session's first model call: rules, skill listings and tool definitions, before any work. A session is left out when its start was not captured with this measurement (it began before the measurement existed, or its early records are gone), and the figure says how many. |

The page reports tokens, not money: prices differ by provider and plan.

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

Each action shows an icon for its kind, the change to make, and a bar comparing its tokens at stake
with the other actions'. **Why this** opens the evidence behind it and the lever it pulls. **Trim
what loads every call** also opens to show [what loads at startup](#what-loads-at-startup).

**Mark as tried** opens the change form with the action's title, the repo the page is showing, and
the problem to watch already filled in. Saving it starts a comparison under
[Did your change work](#did-your-change-work). **Trim what loads every call** has no problem to
watch: the change is recorded, and its effect shows in **Median startup context** instead.

### Copy agent prompt

**Copy agent prompt**, under the actions, copies where your tokens go, these actions, and
[the conditions problems follow](#do-problems-follow-a-condition) as text, and asks the agent what exactly to
edit and how to check that it helped.

With a repo selected in **Viewing**, the prompt covers that repo only. It names the repo, sets the
repo's sessions, tokens, median session and re-read share beside the figures for all repos, and
asks the agent to list changes inside the repo (its instruction files, project skills, scripts and
tests) apart from changes to your global setup. The all-repos figures are fetched when you copy, so
copying can take a moment; if they cannot be loaded, the prompt says so and leaves out the
comparison. With **Activity outside listed repos** selected, the prompt says so and has no repo to
change.

## Do problems follow a condition?

The packages, skills, repos, harnesses and models whose sessions had clearly more or fewer problems
(spikes, loops or read warnings) than sessions without them. Each row is one line: the condition, a
pill saying how much more (amber, rising arrow) or less (green, falling arrow) often the problem came
with it, and the session counts, such as "6 vs 3 sessions".
Hover the counts for the full comparison: "6 of 68 sessions with it · 3 of 142 without".

A row appears only when the comparison has at least 10 sessions on each side, rates more than 20%
apart, and at least 5 sessions with the problem on the side that has more of it. Fewer than that is
a handful of sessions, often one stretch of deliberate work, so the section says nothing stands out
yet. Up to three rows that go with more problems lead, largest difference first.

A condition goes with problems; it does not cause them. So a row does not tell you to turn
something off. Instead:

- **N sessions** lists the sessions behind the row, each with its measured cause. Select one to
  open it.
- When most of those sessions share a measured cause, such as a large file read, the row names the
  fix for that cause, and **Mark as tried** opens the change form with it, the problem to watch and,
  for a repo, the repo, so [Did your change work](#did-your-change-work) can judge it.
- When the causes are unknown or split, the row says to open the sessions before changing anything.
- **Expected** hides a row whose problems came from work you meant to do, such as running an audit
  across a whole app. The section lists hidden rows with **Undo**. The marks are kept in this
  browser, and the copied agent prompt tells the agent not to recommend changing them.

Up to three conditions that go with fewer problems follow on one line; hover one for its counts.
A package and a skill with the same name show once, as the package.

### All comparisons

**All comparisons**, at the foot of the section, opens one card per kind of condition: repos, and
packages and skills. Harnesses and models are compared only in the rows above. A package and a skill
it ships usually cover the same sessions, so they share one **Packages and skills** card and each
name appears once. Each card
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

## Did your change work

Select **+ Mark a change** when you change your setup, record a change you made earlier, or use
**Mark as tried** on an action. The change's effective time splits sessions into before and after.
Sessions that span that time are left out. Redundant full-suite runs can be watched but never
compared, because their evidence covers the whole report. **Edit change** corrects a record and
keeps its history.

Each watched problem moves through these states:

| State | Meaning |
| --- | --- |
| **Recorded** | Saved; no sessions in its scope yet. |
| **Collecting** | Needs more sessions before or after the change. |
| **Comparison available** | Both sides have enough sessions to compare. |
| **Can't compare fairly** | The scope or timing evidence is not enough for a fair split. |

Each watched problem shows two small bars, the share of sessions with the problem before the change
(gray) and after it (green when fewer, red when more). **Show on chart** zooms
[Where your tokens go](#where-your-tokens-go) to the day around the change.

Once a comparison is available, the card reads:

| Result | Meaning |
| --- | --- |
| **Early signal** | The rates moved, but the evidence is still too small for a percentage. |
| **No clear change** | The after rate is within 20% of the before rate. |
| **Fewer** or **More** … after | The rate moved by 20% or more. This is an association: a reason to look closer, not proof that the change caused it. |

Loops and spikes are counted by the rules under
[Findings](#findings) on both sides of every comparison. A result you
saw before those rules were corrected was computed under the older ones and may read differently
now.

## Explore

Closed until you open it. Every block in it is a finding whose title is the recommendation, such as
"Large command output is behind 4 of 6 spikes: limit what it prints"; open it for the evidence. A
pattern that recommends nothing is not shown, and **Full data** at the bottom keeps every table.

### Findings

| Finding | Shown when | Inside |
| --- | --- | --- |
| **Spikes** | The report has spikes | Each session's largest spike, explained (see [What a spike is](#what-a-spike-is)), with a link to open the session |
| **Tool loops** | A command or file read repeated 8 or more times in a row | Each loop and its session |
| **Document reads** | Large or repeated document reads were flagged | The reads, grouped by kind |
| **A dominant tool group** | One tool group takes 40% or more of measured tool tokens | Each group's share, and its heaviest tools |
| **Startup** | A package loads at startup and **Do next** does not already list **Trim what loads every call** | [What loads at startup](#what-loads-at-startup) |

The spikes finding names a fix when most spikes share a measured cause; otherwise it says to open
the largest. Three rules decide what the findings count:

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

### Full data

Every table behind the findings, closed until you open it: [Compare setups](#compare-setups),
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
| **Unknown** tokens per tool call | Every session in the row mixed several agents in captures recorded before agents were counted separately, so their tool-call counts cannot be trusted. |

A session that used more than one model is counted under its harness but under no model, so the
model rows can add up to fewer sessions than their harness row.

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
