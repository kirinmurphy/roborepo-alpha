# Telemetry audit guide

`/telemetry-audit` reads the token usage RoboRepo captured on your machine and tells you three things:
where avoidable tokens go and why, whether the changes you made since the last audit helped, and how
your setups compare. Then it helps you fix the problem you pick.

## Before you start

Telemetry is opt-in and stays on your machine. Turn on **Token Activity Tracking** in the portal's
Settings, or run:

```sh
roborepo telemetry enable
```

That installs the audit too. Start a new agent session and work as usual: the audit needs some captured
sessions before it has anything to say, and about 10 on a setup before it ranks that setup.

## Run it

Type `/telemetry-audit` in an agent session.

```mermaid
flowchart LR
  audit["/telemetry-audit"] --> report["Report: problems, verdicts, setups"]
  report --> pick["You pick one problem"]
  pick --> fix["The agent proposes a fix; you approve it"]
  fix --> mark["The change is marked as tried"]
  mark --> work["About 10 more sessions"]
  work --> audit
```

| Part of the report | What it tells you |
| --- | --- |
| **Data gaps** | Shown only when figures are incomplete: a harness whose token counts could not be read, or a model with no known price |
| **Since the last audit** | Sessions and tokens since then, packages and skills added or removed, and a verdict for each change you marked |
| **Top problems** | Up to three, highest cost first: what is wrong, why it costs tokens, how big it is, the evidence, and the fix |
| **Trying** | Changes still collecting sessions |
| **Not measured** | Checks without enough data yet, or whose tokens mostly have no known price, and what they lack |
| **Where the tokens go** | Your total, its largest parts, and what a typical session starts with |
| **Setups** | For each model, your best and worst setup by cost per tool call, and what differs between them |

The audit reads and reports without asking. It asks before any fix, plan, or marker for a change. The one
thing it writes on its own is a note that the audit ran, which the next audit counts from.

### What a cost unit is

Tokens do not all cost the same. Earlier conversation that is sent again costs a tenth of new text or
less, and what the model writes costs five times as much or more. Counting tokens alone can praise a
change that used fewer tokens and cost more.

So the audit sizes problems, ranks setups and judges long sessions in **cost units**: one is the price of
one new token on the same model. A session that sends 1,000 new tokens and rereads 100,000 at 0.05 each
costs 6,000 units. Token counts are shown beside them.

- **They are not dollars.** Each model is measured against its own price, so the audit cannot say that one
  model is dearer than another.
- **They follow published API prices,** which may not match how a subscription counts usage.
- **Usage without a known price is left out and counted,** never guessed. Its model is named when the capture
  says which one it was.

A problem's size is what you could save at most, not a promise. Two problems can count the same tokens, so
do not add them up.

## Mark a change as tried

A change is only judged if it is recorded. `roborepo update` records large changes to RoboRepo's own rules
and skills for you, and prints each marker's id. Smaller ones, a rewrite of about the same length, and
changes to anything else still need a mark. The audit makes them in three ways:

- **A fix you approved:** it offers to record it once the fix is in effect. A fix that still has to merge,
  or to reach your setup through `roborepo update`, gets a command to run afterwards.
- **A fix that needs a plan:** the command goes in the plan, to run after the merge.
- **A change you made yourself:** RoboRepo sees packages and skills come and go, but not an edit to an
  instruction file, a harness setting or a habit. The audit asks, and records what you tell it.

You can also record one between audits. In an agent session, type `/telemetry-marker` and say what changed:
the agent fills in the options. Or run the command yourself:

```sh
roborepo telemetry mark --type change --action-kind long_sessions --scope all \
  --title "Compact before each step gets expensive"
```

If the update already recorded the change and you want it judged another way, add `--supersedes <marker-id>`:
it replaces that marker and keeps its time, but copies nothing else. Pass `--scope all` again, and
`--sessions-using <skill>` for a skill's marker.

Record it when the change takes effect. For a change to RoboRepo's own rules, skills or hooks, that is
after the merge and `roborepo update`, not when you edit the file. The verdict compares the sessions
before that moment with the ones after it. For a change to one skill, add `--sessions-using <skill>`, so
only sessions that loaded it are compared. See [Markers](../reference/telemetry.md#markers) for every
option.

## Read a verdict

| Verdict | Meaning | What to do |
| --- | --- | --- |
| **Collecting** | Fewer than 10 sessions have followed the change | Keep working |
| **Worked** | The figure improved by 20% or more | Keep the change |
| **No clear change** | It moved by less than 20% | Revert it, or try something else |
| **Got worse** | It worsened by 20% or more | Revert it |
| **Can't judge** | Too little happened before the change, the figure was not captured, or too few sessions have a cost that can be compared | Nothing; the verdict names the reason |

Three things limit what a verdict can say:

- **It is an association.** The sessions before and after are different work in different weeks. A verdict is
  a reason to look closer, not proof.
- **Changes made close together are measured together.** When another change falls among the 10 sessions on
  either side, the audit names it beside the verdict, as in "worked, mixed with +package jdocmunch". Space
  your changes out to tell them apart.
- **A cost verdict covers one model.** It compares only sessions on the same model whose cost is fully known,
  and says how many it left out. Claude sessions captured before RoboRepo recorded how long Claude caches a
  write are left out, so the first cost verdicts need about 10 newer sessions before the change too.

## Read the setups

A setup is the packages and skills you had on, the harness, and the model. Setups with at least
10 sessions are ranked by cost per tool call, separately for each model. One with fewer than 10 sessions whose
cost is fully known has no figure yet. The report also says how many were too small to rank and how
many sessions could not be placed.

A setup used for harder work looks more expensive. Read a difference between two setups as a question to ask,
not an answer.

## Without an agent

`roborepo telemetry report` prints the same actions and the usage figures in the terminal. Setups,
what happened since the last audit, and the verdict on each change are only in
`roborepo telemetry report --format json`, the document the audit reads. See the
[Telemetry Service Reference](../reference/telemetry.md) for its fields, and for capture, retention and
privacy.

## Independent check

To confirm that the report's calculations hold for your own telemetry, run:

```sh
roborepo telemetry oracle
```

It recomputes selected analytics with a separate, deliberately simple implementation over the same
local evidence and compares the two. The checked calculations are harness-scoped sessions, mirrored
operation deduplication, condition comparisons, change boundaries and exclusions, evidence gates,
per-call regression, and harness-local loop detection. Add `--json` for a machine-readable result.

| Status | Exit code | Meaning |
| --- | ---: | --- |
| **Passed** | 0 | Both implementations agree, and every required row could be interpreted independently. |
| **Failed** | 1 | The two implementations disagree on at least one checked calculation. |
| **Partial** | 2 | Checked values agree, but some evidence could not be interpreted independently. |
| **Unavailable** | 2 | There is no evidence (`Evidence: 0 events`), the evidence includes shapes the check cannot interpret (named on the `Issues:` line), or the evidence could not be read (named on the `Error:` line). |

Exit code 2 means the check was inconclusive: it neither passed nor found a disagreement.

The check does not prove that capture is complete, verify every number in the report, or show that a
condition caused an outcome. Its output contains only aggregate counts, coverage categories, and the
names of fields that differ: never raw events, prompts, file paths, or command output. The same
comparison runs in CI against fixed sample data, so a disagreement on your machine points at
evidence the sample data does not cover.
