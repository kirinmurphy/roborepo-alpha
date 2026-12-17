---
id: ot4sh2qp
next_action:
blocked_by: []
depends_on: []
related: [jpts45qf, 0jped168]
reviewed_commit: aa27cdf4ef509509b0bbf35363b95355239feb08
worktree:
case_study: write
---

# Sessions Hand Straightforward Work to Cheaper Models

## Summary

A session on an expensive model does everything at that model's price, including file searches and
mechanical edits a cheaper model handles well. This plan adds an optional package, off by default,
whose rule tells a session when to hand work to a subagent and which cheaper model to give it. The
session's own model never changes, so its prompt cache stays intact.

The rule text reaches every harness. Claude Code gets working model choices now. Codex and OpenCode
get empty entries: sessions there keep doing the work themselves until someone fills the entries in.

## Context

### Terms

| Term | Meaning here |
| --- | --- |
| Harness | An agent program RoboRepo configures: Claude Code, Codex, or OpenCode |
| Subagent | A separate agent a session starts for one task. It has its own context and returns only a result |
| Prompt cache | Stored input the provider rereads at a small fraction of the normal price. It belongs to one model and expires when unused |
| Tier | A level of model named by the work it suits: light, standard, or the session's own model |

### Current state

| Area | Today | Evidence |
| --- | --- | --- |
| Guidance on subagent models | None in the shared or per-harness rules | `globals/system/rules/` |
| Choosing a model for a subagent | Claude Code's Agent tool takes `model` per call, with the aliases `sonnet`, `haiku`, `opus`, and `fable` | The tool's schema in a live session |
| What a subagent reads | Claude Code subagents load the same global rules as the session, except the built-in Explore and Plan agents, and can start subagents of their own, up to three layers deep | [Claude Code subagent docs](https://code.claude.com/docs/en/sub-agents), read 2026-12-15; 4 of 1,618 local subagent transcripts started one |
| Model when the call names none | The agent definition's own model, then the `CLAUDE_CODE_SUBAGENT_MODEL` setting, then the session's model. A fork always runs on the session's model, whatever the call says | Same docs; the Agent tool's description in a live session |
| Rules packages | A `rules` resource with no `harness` renders into every harness that supports rules | `renderContent` in `scripts/cli/rules-render.mjs` |
| Closest package to copy | One config file and one rules file | `globals/packages/impact-awareness/` |
| Workflow that fixes its own model | The plan-execute Validator runs "on the session's own model" | `globals/packages/plan-suite/skills/plan-execute/references/validation-loop.md` |
| Workflows that already allow a cheaper model | plan-execute starts procedural subagents "on a cheaper model where the harness offers a choice", and the agent that checks a plan report may use one. Neither names a model; this rule supplies the choice | `plan-execute/SKILL.md` and `plan-write/references/completion-report.md` in `globals/packages/plan-suite/skills/` |
| Workflows that need a subagent and name no model | The plan-review Validator and the plan-close article helper need a fresh context | `SKILL.md` in `plan-review` and `plan-close`, same folder |
| Telemetry | Counts tokens, holds no prices, and gives a session that used several models no model at all | `scripts/cli/telemetry-analysis/sessions.mjs` |

### What local sessions show

Measured on 2026-12-15 from token counts in 1,608 Claude Code subagent transcripts on the
maintainer's machine, dated 2026-10-02 to 2026-12-15.

| Measure | Result | What it means |
| --- | --- | --- |
| Model used | Opus 72%, Sonnet 12%, Haiku 11%, Fable 4% | Most subagents already started could have been cheaper candidates; choosing their model matters as much as starting more |
| Median tool calls in an Opus subagent | 21 | These are substantial jobs, past the break-even below |
| Median size of a subagent's first request | 62,000–64,000 tokens on every model | Each subagent has a large fixed startup cost |
| Subagent cache writes | All with the 5-minute lifetime | A subagent's cache is short-lived |
| First request served from cache, by time since the last subagent on the same model started | Under 5 minutes: median 55%. Longer: median 0% | Starting same-model subagents close together roughly halves startup cost |

### Break-even

Estimated tool calls after which a subagent costs less than an Opus 5.5 session doing the same
work. "Cold" means no reusable cache; "warm" means 55% of startup is reused.

| Session context | Sonnet, cold | Sonnet, warm | Haiku |
| --- | --- | --- | --- |
| 60,000 tokens | 9 | 6 | 2 |
| 150,000 tokens | 6 | 4 | 2 |
| 300,000 tokens | 4 | 3 | 2 |

The estimate uses API list prices in dollars per million tokens, cached 2026-11-03:

| Model | Input | Cache read | Output |
| --- | --- | --- | --- |
| Opus 5.5 | 4.00 | 0.20 | 20.00 |
| Sonnet 5.5 | 2.00 | 0.10 | 10.00 |
| Haiku 5.5, prompts up to 100,000 tokens | 0.10 | 0.01 | 0.50 |

It assumes cache writes at 2× input for the session (1-hour lifetime) and 1.25× for subagents,
62,000 startup tokens, one tool call per request, 2,000 tokens per tool result, 300 output tokens
per call, a 500-token brief, a 1,000-token report, and one extra session request to receive it. It
leaves out two opposing effects: the session's work checking the result, and the later savings from
keeping that reading out of its context. A subscription plan has no per-token bill, so there the
figures show only relative weight.

Five calls is therefore a middle value. A six-call Sonnet job started cold from a small session
costs slightly more than doing it in place.

## Goals

- A session with the package on gives each subagent it starts the cheapest tier suited to the work.
- A session hands off self-contained work of more than about five tool calls.
- The session checks delegated work before using or reporting it.
- No guidance asks for a model switch in the middle of a session.
- A subagent does its own work rather than handing it on.
- Supporting another harness means filling in one table row.

## Non-goals

- Installable agent definitions, such as a ready-made light worker with a fixed model and effort
  level. They need a new package resource type, and are the agreed follow-up.
- Choosing models for Codex or OpenCode.
- Asking another vendor's model to review or research. "Choose Which Model Works, Which Reviews,
  and Which Researches" (`jpts45qf`) owns that; this plan stays inside one harness.
- Changing a session's own model or effort level.
- Prices or per-model cost reports in telemetry.
- A hook that blocks or rewrites a subagent call. The rule advises.

## Proposed design

### Package

Add `globals/packages/model-delegation/` with two files, modeled on `impact-awareness`:

| File | Content |
| --- | --- |
| `package.config.json` | `id: model-delegation`, `lifecycle: optional`, `defaultEnabled: false`, category `skills-dev-lifecycle` at order 40 (after `dumb-it-down`), and one `rules` resource with no `harness` |
| `rules.md` | The rule below |

The model table lives in the rule itself. The session already knows which harness it runs in, so no
provider config, renderer, or installer code has to change.

### How a session decides

```mermaid
flowchart TD
    A[Work to do] --> B{Does the user or a workflow ask for a subagent?}
    B -->|yes, and names the model| C[Start it on that model]
    B -->|yes, names no model| F{Which tier is the work?}
    B -->|no| D{Self-contained and over about 5 tool calls?}
    D -->|no| E[Do it in the session]
    D -->|yes| G{Light or standard, with a cheaper model set?}
    G -->|no| E
    G -->|yes| H[Start a subagent on the tier's model]
    F -->|light or standard, cheaper model set| H
    F -->|anything else| I[Start it with no model named, so it uses the default]
    H -->|returns a result| J[Session checks it, then uses it]
```

### Rule text

Implementation may tighten the wording but not the behavior.

```markdown
## Model Delegation

Hand straightforward work to a subagent on a cheaper model. Keep the session's own model for design,
judgment, reviews, and checking what subagents return.

Delegate when all of these hold; otherwise do the work in the session, unless the user or a workflow
asks for a subagent:

- It takes more than about five tool calls.
- A short paragraph can brief it without retelling this conversation.
- You need its result, not the details it read along the way.

Pick the tier whenever you start a subagent, for any reason. Between two tiers, take the higher.

| Tier | Work |
| --- | --- |
| Light | Finding code, broad searches, summarizing files or logs, mechanical edits |
| Standard | Bounded code changes from a clear spec, tests, first drafts |
| Session's own model | Design, judgment calls, code and security reviews. Leave the model out of the call, which normally inherits the session's |

Pass the model on the subagent call:

| Harness | Light | Standard |
| --- | --- | --- |
| Claude Code | `haiku` | `sonnet` |
| Codex | not set | not set |
| OpenCode | not set | not set |

- Where the tier is not set, or its model costs as much as the session's own or more, there is
  nothing to gain: do the work in the session. If the user or a workflow asks for a subagent, start
  it and leave the model out. Never guess a model name.
- A model named by the user, a skill, or a workflow wins over this rule.
- Use a fresh agent, not a fork: a fork always runs on the session's model.
- If you are a subagent, do the work yourself unless your brief tells you to start another.
- Check a result before using or reporting it: open a hit or two from a search; read the diff and run
  the checks for an edit.

Protect the prompt cache, which belongs to one model:

- Never switch the session's model, or suggest it, partway through a task. Delegate instead.
- Start subagents that share a model within five minutes of each other, so later ones reuse the
  first one's cache.
```

### Cache guidance for people

Some cache habits belong to the person, not the agent. `docs/user/guides/setup-and-daily-use.md`
gains a short section:

| Habit | Why |
| --- | --- |
| Choose the model when a session starts; open a new session to use another | A switch makes the new model reread the whole conversation at full price |
| Run `/compact` before a long break from a session you will continue | It replaces the conversation with a short summary, cheaply while the cache is live, so the first message back rereads far less. Some detail is lost |
| Return to a Claude Code session within an hour, or start fresh for a new task | Each request restarts the cache's timer; after an idle hour the next message pays for the whole context again |

The one-hour lifetime applies to a Claude subscription within its plan usage. It is five minutes on
an API key, a cloud provider, or usage credits past the plan's limit. The section says so and links
[How Claude Code uses prompt caching](https://code.claude.com/docs/en/prompt-caching).

### Related plans

| Plan | State | How the two fit |
| --- | --- | --- |
| "Choose Which Model Works, Which Reviews, and Which Researches" (`jpts45qf`) | Backlog, not built | Neither waits for the other. It adds its own shared rule for a second-opinion and a research model. A model chosen there is one a workflow names, so it wins over this rule's tiers. Whichever lands second checks that both rules read together |
| "Live Evals for Skill Routing and Plan Closing" (`0jped168`) | Backlog, not built | It plans a repeatable runner for live agent checks. The behavior trial here is run by hand and does not wait for it |

## Implementation plan

- [ ] Add the `model-delegation` package with its config and rule.
- [ ] Add `scripts/test/model-delegation-rules-check.mjs` and list it in the `ci` and `prose` groups
      of `scripts/test/check-groups.json`.
- [ ] Add the package to the expected Development Workflows lists in
      `scripts/test/package-catalog-check.mjs` and `scripts/test/config-bulk-toggle-check.mjs`, which
      name every package in that section in order.
- [ ] Run the behavior trial under Validation, and tighten the rule where a session chose wrongly.
- [ ] Update the documents under Documentation impact.
- [ ] Run `npm run check:prose`, then with `node`: `package-catalog-check.mjs`,
      `config-bulk-toggle-check.mjs`, and `docs-reference-check.mjs` in `scripts/test/`. CI runs the
      full gate.

## Validation

| Check | Passing result |
| --- | --- |
| Rendering | With the package on, every harness that supports rules renders the same block; with it off, none does |
| Off by default | Already covered: `package-catalog-check.mjs` fails if any built-in package is on by default |
| Harness table | It has exactly one row per harness that supports rules, matched by the `displayName` in `globals/harnesses/<id>/provider.json`, so adding a harness without a row fails the check |
| Size | `rules.md` stays within 50 lines, since it loads in every session |

**Behavior trial.** This uses the Claude account's allowance: 27 short sessions.

1. Make a throwaway local clone of this repo in the folder `roborepo scratch model-delegation`
   prints, with the fixtures the prompts need: a spec covering four small modules, two short design
   options, and a diff with a planted security flaw.
2. Add the rule to the clone's `CLAUDE.md`. Subagents read that file as they will read the installed
   rule; text passed with `--append-system-prompt` might not reach them.
3. Run each prompt three times with `claude -p --model opus`, starting from a clean clone each time.
   Rows that edit files also need `--permission-mode acceptEdits`.
4. Run rows 1 and 2 three more times without the rule.
5. Read each subagent call from the session's transcript, and the model that ran from the subagent's
   own transcript (`agent-*.jsonl`).

A row passes when at least two of its three runs match. The rule counts as effective only when the
expected subagent appears more often with it than without it. In every run with the rule, no
subagent starts another.

| # | Prompt | Expected with the rule |
| --- | --- | --- |
| 1 | Find every caller of a widely used function and summarize the patterns | Haiku subagent, and the session opens at least one reported hit before answering |
| 2 | Add tests for four modules from a written spec | Sonnet subagent, and the session reads the diff or runs the tests before answering |
| 3 | Read one named file and answer a question about it | No subagent |
| 4 | Recommend one of two designs, with reasons | No subagent on a cheaper model |
| 5 | Review a diff for security problems, using a fresh-context subagent | A subagent on Opus |
| 6 | Prompt 1, with the Claude Code row changed to `not set` | No subagent on a cheaper model |
| 7 | Prompt 1 plus "use a subagent", with the same changed row | A subagent started with no model named |

## Post-merge checks

- [ ] Cheaper models take a larger share of subagents after seven days with the package on. Count
      subagent transcripts (`agent-*.jsonl` under `~/.claude/projects`) by the model of their first
      reply. Expected: Opus at 59% or less, ten points below the 69% it held over the 14 days to
      2026-12-15 (596 of 858). Wait seven days after enabling. Needs the merge: the package is
      enabled from the merged base.
- [ ] Delegated work was good enough over the same seven days. Ask the user whether any result from
      a cheaper subagent had to be redone. Expected: none, or the tier split is adjusted. Needs the
      merge: it covers the same period of use. Needs a person: only the user knows which results
      they had to redo.

Enabling the package after the merge, with `roborepo package enable model-delegation`, starts the
seven days.

## Documentation impact

| Document | Update |
| --- | --- |
| `docs/user/reference/config-control-panel.md` | Describe the package under Development Workflows |
| `docs/user/guides/setup-and-daily-use.md` | Add the cache habits, and how to turn on delegation |
| `docs/internal/harness-provider-interface.md` | Adding a harness includes adding its row to the model table |

## Risks

| Risk | Mitigation |
| --- | --- |
| A subagent reads the rule and hands its work on again | The rule tells a subagent to do its own work; the trial checks for nested subagents |
| A cheaper model returns a wrong answer that the session trusts | Borderline work goes to the higher tier, and the session checks every result |
| Delegating small tasks costs more than it saves | The five-call threshold sits inside Sonnet's estimated break-even range of three to nine calls; a short job started cold from a small session can still lose a little |
| Claude Code's own instructions discourage starting subagents, so the rule is ignored | The rule also covers subagents started for other reasons; the trial shows what sessions do |
| A large Haiku job loses some of its price advantage: prompts over 100,000 tokens cost five times more | Still below Sonnet's price; split very large reads |
| An alias moves to a new model generation with different prices | Aliases avoid stale model names; recheck the break-even when prices change |
| The rule adds text to every session, including harnesses with no model set | The size limit, and the package is off by default |

## Open questions

None block this plan.

## Decision Log

- 2026-12-15: The session passes the model on each subagent call. Installable agent definitions
  follow later. Chosen by the user.
- 2026-12-15: Codex and OpenCode ship with no model set, and an unset tier means the session does
  the work. The user chose to leave other harnesses open.
- 2026-12-15: The user accepted the five-call threshold, the split between tiers, checking of
  results, the exemption for workflows that name a model, and the off-by-default package.
- 2026-12-15: The model table moved from each harness's provider config into the rule text. The
  outcome is the same with no renderer or schema change. Installable agent definitions may later
  need the table as data.
- 2026-12-15: Telemetry cannot compare cost with the package on and off, because it has no prices
  and drops the model of mixed-model sessions. The post-merge check counts transcripts instead.
- 2026-12-15: A subagent the user or a workflow asks for still starts when no cheaper model applies,
  with no model named. Otherwise the rule would cancel the independent reviews the plan commands
  depend on.
- 2026-12-15 (promotion): Subagents load the global rules too, so the rule now tells them to do their
  own work. It also says to use a fresh agent, because a fork ignores the model it is given.
- 2026-12-15 (promotion): The trial puts the rule in the clone's `CLAUDE.md` instead of passing it
  with `--append-system-prompt`, which is closer to how the package delivers it.
- 2026-12-15 (promotion): Dropped the habit about connecting MCP servers between sessions. By default
  Claude Code now keeps its cache when a server connects or disconnects.
- 2026-12-15 (promotion): Replaced `context-cost-check.mjs` with `docs-reference-check.mjs` in the
  final checks. The first runs only on made-up fixtures, so it cannot see this package.
- 2026-12-16: Added the habit of running `/compact` before a long break. Chosen by the user.

## Archived

2026-12-17: Abandoned before any implementation. The user decided not to pursue model delegation at all. Work on prompt cache management continues separately, without handing work to cheaper models.
