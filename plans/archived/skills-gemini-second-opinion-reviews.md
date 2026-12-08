---
id: bgdjt9h3
next_action:
blocked_by: []
depends_on: []
related: [wrn95en9, 0jped168]
reviewed_commit:
worktree:
---

# Every Verification Step Can Use More Than One Model

## Summary

Every check RoboRepo runs on agent work today is done by the same model that wrote the work: a
separate Validator pass on the author's model checks the plan, and the implementer's model runs the
validation loop over its own code and tests. This plan lets the person send any scoped, read-only
job to whichever models they have connected (Claude, Codex, and Gemini once its helper exists), pick
which models handle which kind of work, and see on the Agents page which models are ready. A new shared rule and the
plan-suite skills will advocate one principle: verification and evaluation include at least one model
from a family other than the author's whenever one is connected.

No model gets a fixed role. The person chooses defaults per kind of work and overrides them per
request; RoboRepo suggests, measures, and reports.

## Context

### Terms

| Term | Meaning here |
| --- | --- |
| Harness | An agent program RoboRepo configures and delivers rules, skills, and hooks to. Today: Claude Code and Codex |
| Model family | Models from one vendor: Claude (Anthropic), GPT through Codex (OpenAI), Gemini (Google). Models in one family share training and blind spots |
| Model connection | A way RoboRepo can run one read-only prompt on a model and read its answer, without that model editing anything |
| Kind of work | A category of delegated job: verification, evaluation, or design critique. Each has its own default set of connections |
| Same-family review | A review by a model from the author's family, even with a fresh context |

### Current state

| Area | Today | Evidence |
| --- | --- | --- |
| Plan validation | A separate Validator pass, on the same model as the plan's author | `globals/packages/plan-suite/skills/plan-write/SKILL.md` |
| Implementation validation | A fresh-context subagent on the session's own model | `globals/packages/plan-suite/skills/plan-execute/references/validation-loop.md` |
| Cross-family review | Only CodeRabbit, only after a pull request opens, and only on repos where its GitHub App is installed | `modules/delivery/reviewers/coderabbit.mjs` |
| Claude headless | `claude -p` with `--output-format`, `--permission-mode`, `--disallowedTools`, and `--model` is installed | `claude --help` on this machine |
| Codex headless | `codex exec` with `--sandbox read-only`, `--output-schema`, `--json`, and `--model` is installed. Codex is already a supported harness | `codex exec --help`; `scripts/harnesses/registry.mjs`, `scripts/harnesses/codex/index.mjs` |
| Gemini | Not reachable. The harness was retired in pull request 132; the read-only `agy` helper is designed in plan `wrn95en9` and not built | That plan's Open facts |
| Agents page | Lists harnesses in the config grid (`configFiles` in `portal/config/templates.js`) and packages in tabs. Nothing lists model connections | `portal/config/templates.js`, `scripts/cli/portal-routes-config.mjs`, `scripts/cli/portal-routes-packages.mjs` |

So two families are reachable today without new installs, and a third arrives with the helper.

A fresh context removes the implementer's narrative but not the model's habits. Research on LLM
judges reports that a model favours its own outputs, and that the harmful part of the bias appears
where the judge makes the same mistakes as the generator
([Do LLM Evaluators Prefer Themselves](https://arxiv.org/html/2504.03846v3);
[Bias in the Loop](https://arxiv.org/pdf/2604.16790)). No study found compares same-family and
cross-family reviewers on code review directly, so this plan measures it on RoboRepo's own history.

### What is known about current models

All figures are vendor-reported and gathered on 2026-12-08; none were reproduced. SWE-sweep,
Terminal-Bench, and FrontierCode are coding benchmarks: the model fixes real repository issues or
completes terminal tasks, and the score is the share solved. The *harness* is the agent program
around the model; mini-SWE is a minimal open harness, and the provider harness is each vendor's own
agent.

| Claim | Source | Caveat |
| --- | --- | --- |
| Gemini 4 Neon resolved 12.8% of SWE-sweep tasks in mini-SWE and 39.0% inside Antigravity; Claude Opus 5.5 scored 10.1% and GPT-6.2 Sol 8.3% in the provider harness | [The New Stack](https://thenewstack.io/gemini-neon-antigravity-harness/), [Gemini 4 Neon benchmarks](https://emergent.sh/learn/gemini-4-neon-benchmarks) | SWE-sweep is Google's benchmark; the harness changed the score threefold |
| Neon 65.2% on Terminal-Bench 4.1, 46.2% on FrontierCode 2.0 against Opus 5.5's 47.3% | Same | Gaps under 1.5 points on those two |
| Gemini 4 Hydrogen beats Sonnet 5.5 on SWE-sweep but trails it on Terminal-Bench 4.1 | [Gemini 4 Hydrogen](https://blog.invidelabs.com/gemini-4-hydrogen-benchmarks-pricing/) | Vendor figures |

The families are close on coding benchmarks and scores swing with the harness. That argues for
letting the person choose and for measuring on RoboRepo's own work, rather than hard-coding a
model to a role.

## Goals

- The person can send one scoped, read-only job to any connected model, or several at once, with
  one command.
- The person sets which connections handle each kind of work, on the Agents page, and can name
  different models in a single request.
- Plan-suite verification and design-critique steps, and any eval that asks for evaluation, use the
  person's chosen set for that kind of work.
  When every chosen connection is in the author's family, the step's report says the check was
  same-family.
- The Agents page shows each connection's readiness and the kinds of work it is chosen for.
- A replay of past work measures what a cross-family reviewer catches that a same-family one
  missed, and the result shapes the suggested defaults.

## Non-goals

- New harnesses: Gemini stays a model connection only, through plan `wrn95en9`.
- Delegated models writing, editing, committing, or pushing. Every connection is read-only; the
  calling session applies changes.
- Blocking a step on another model's findings by default.
- How RoboRepo decides whether to ask CodeRabbit for a review. That is separate work.
- Automatic routing that picks a model per task without the person's settings.

## Proposed design

### Model connections

Each connection is a small adapter that runs one read-only prompt and returns the answer as
untrusted data.

| Connection | Family | Read-only run | Ready when |
| --- | --- | --- | --- |
| `claude` | Claude | `claude -p` with edit, write, and shell tools disallowed and JSON output; exact flags from Open fact 1 | `claude` on `PATH` and signed in |
| `codex` | GPT | `codex exec --sandbox read-only --output-schema <file> --json` | `codex` on `PATH` and signed in |
| `gemini` | Gemini | The `agy-helper` wrapper from plan `wrn95en9` | That package is enabled and its status check passes |

A connection may also name a model inside its family (`codex:<model>`, `claude:<model>`), passed
through `--model`. Adapters never pass a flag that skips the tool's own permission checks, and pass
no `-c` config overrides to `codex exec`, which the protected-branch push hook denies for some keys.

### Delegating a job

```mermaid
sequenceDiagram
    participant S as Calling session or person
    participant A as roborepo ask
    participant C as Connection adapter (one per model)
    participant M as Model CLI (read-only)
    S->>A: prompt file + connections (named, or a kind of work)
    A->>A: resolve a kind of work to the person's chosen connections
    loop each chosen connection
        A->>C: prompt
        C->>M: read-only run
        M-->>C: answer
        C-->>A: answer inside untrusted-data markers, or a failure
    end
    A-->>S: one result per connection, each labelled with model and family
    S->>S: verify each claim against the code, then act or reject with a reason
```

- **`roborepo ask`** takes a prompt file and either `--models claude,codex:<model>,gemini` or
  `--for <kind of work>`. It runs each connection once and returns one labelled result per
  connection. A failed, timed-out, or quota-limited connection is reported and the others still
  return.
- **`roborepo review --step <step> --plan <id> [--models <list>]`** builds the prompt for a
  plan-suite step from the plan, the diff, the gate output, and a rubric template, then calls
  `roborepo ask` with `--models` when given, and otherwise with `--for` the step's kind of work. Prompt assembly lives in one tested place, so every model sees the same prompt.
- **In chat**, the person can say "have Codex and Gemini review this"; the skill turns that into
  `--models`. Their words override the defaults for that request only.

### Kinds of work and suggested defaults

The person's settings decide. These are the defaults a fresh install suggests, and the replay
evaluation may change them.

| Kind of work | Plan-suite steps that use it | Suggested default |
| --- | --- | --- |
| Verification | Last pass of `/plan-execute`'s validation loop, including which requirement has no test that would fail; `/plan-review`'s check of the work | Every connected family other than the author's |
| Evaluation | Any eval or experiment judge that calls `roborepo ask --for evaluation` | Every connected family |
| Design critique | `/plan-promote`'s simplicity and missing-case checks | One family other than the author's |

Any other job, such as a large read across many files, names its models with `--models`.

### The principle in rules and skills

A short shared rule says: verification and evaluation work should include at least one model
from a family other than the author's when one is connected; use the person's chosen set; treat
every answer as a claim to check; and when only one family is available, say so in the report.
The plan-suite skills (`/plan-execute`, `/plan-promote`, `/plan-review`) cite the rule at their
review steps rather than repeating it. The rule advises and never blocks.

### Settings and the Agents page

The chosen connections per kind of work live in RoboRepo's own settings store, written only from
the Agents page or `roborepo models set`.

A **Model connections** section sits below the harness grid with one row per connection:

| Column | Shows |
| --- | --- |
| Connection | Name and family |
| Status | Ready, or Not ready with the adapter's message for the first failed check |
| Used for | A checkbox per kind of work |

Status comes from each adapter's `--status` check through a new route,
`/api/config/model-connections`, cached for five minutes because the CLIs start slowly. The page
never sends a prompt.

### Measure the defaults

1. Pick 15–20 merged pull requests in this repo where a defect was found after the validation loop
   passed: CodeRabbit findings that led to a fix commit, `/plan-review` findings, or follow-up fix
   pull requests.
2. For each, rebuild what the validation loop's last pass saw: the plan, the pre-fix diff, and the
   gate output.
3. Run `roborepo review --step validation --models <connection>` once per connection on the same
   inputs, so no settings are needed yet.
4. For each connection, record which known defects it names, what else it reports, how many of the
   extras are real, and the time and quota used.
5. Record the results in this plan's Decision Log and set the suggested defaults from them.

## Implementation plan

- [ ] Run Open facts 1–3 and record the read-only flags and status checks for `claude` and `codex`.
- [ ] Add the connection adapters for `claude` and `codex`, each with a run mode and a `--status`
      mode.
- [ ] Add `roborepo ask` with `--models` and `--for`.
- [ ] Add `roborepo review --step validation` and its rubric template.
- [ ] Build the replay set and run the evaluation with `claude` and `codex`; record the results.
- [ ] Add the settings store, `roborepo models set`, and the suggested defaults.
- [ ] Add the shared rule and cite it from the plan-suite review steps.
- [ ] Add `/api/config/model-connections` and the Model connections section on the Agents page.
- [ ] Add the `gemini` adapter once plan `wrn95en9` ships its wrapper, and rerun the replay with it.
- [ ] Update the documents listed under Documentation impact.

## Validation

All automated checks run against fake `claude`, `codex`, and `agy` executables on `PATH`; none needs
an account.

| Check | Passing result |
| --- | --- |
| Read-only argv | Each fake records its argv: `codex` gets `--sandbox read-only` and no `-c`; `claude` gets the disallowed-tools list; neither gets a permission-skipping flag |
| Resolution | `--for verification` with settings choosing `codex` and `gemini` runs exactly those two fakes; `--models` overrides the settings |
| Partial failure | One fake times out and one answers; the result reports the failure and returns the answer, exit 0 |
| Same-family notice | With only same-family connections chosen, `roborepo review` output says the check was same-family |
| Prompt assembly | For a fixture plan and diff, every connection receives a byte-identical prompt on every run |
| Output framing | Every answer is inside untrusted-data markers, including one that contains the marker text |
| Status | Each fake passes, then fails each check in turn; `--status` returns Ready, then Not ready with that check's message |
| Agents page | A portal UI spec shows one row per connection with status and Used-for checkboxes, and a checkbox change persists across reload |
| Rule text | The shared rule passes the repo's rule content and size checks |
| Real run | The replay evaluation completes with real accounts. Needs a person: it uses their subscriptions |

## Documentation impact

| Document | Update |
| --- | --- |
| `docs/user/reference/config-control-panel.md` (the Agents page reference) | The Model connections section, its status, and Used-for settings |
| `docs/user/reference/roborepo-cli.md` | `roborepo ask`, `roborepo review`, `roborepo models set` |
| `docs/user/guides/plan/lifecycle/plan-suite.md` | Which steps use other models and that their findings are advisory |
| `docs/internal/` | Model connection versus harness, so contributors add a connection adapter rather than a provider |

## Risks

| Risk | Mitigation |
| --- | --- |
| Quota or cost per step grows with each connection chosen | One call per connection per step; the person picks the set; time and quota recorded in the replay |
| Noisy findings cost more time than they save | The replay measures noise per connection before defaults are set; rejected findings are recorded with reasons |
| Diff and plan text go to each vendor, including Google, which receives none today | The person turns each connection on; the Agents page lists which are on; the Gemini helper documents what leaves the machine |
| Prompt injection through repo text or an answer | Untrusted-data framing; read-only runs; the calling session verifies each claim against the code |
| A CLI changes its flags or output | Each adapter's status check and parse fail loudly, and the other connections still return |

## Open facts

| # | Unknown | Cheapest experiment |
| --- | --- | --- |
| 1 | Which `claude -p` flags make a run read-only and still let it read files | In a scratch repo, ask it to read a file and to create one, with `--permission-mode plan`, then with `--disallowedTools` for edit, write, and shell; keep the set where the read works and the write does not |
| 2 | Whether `codex exec --sandbox read-only` still loads the repo's `AGENTS.md` and hooks | Run it in a scratch repo whose `AGENTS.md` asks for a marker phrase and whose hook writes a marker file |
| 3 | How each CLI reports sign-in state without sending a prompt | Read `claude --help` and `codex --help` for a status or login-check command, and run it signed out |
| 4 | How long a diff-sized review takes per connection | Time three runs on a mid-sized pull request diff |

## Open questions

- Should a person be able to make a step block on another model's findings? Recommended: not in
  this plan; revisit once the replay shows noise rates.
- Should the author's own family count toward "more than one model" when a different model in the
  same family is chosen, such as Opus checking Sonnet? Recommended: no for the same-family notice,
  since shared training is the point; the person can still choose it.

## Archived

2026-12-08: Superseded by "Every Verification Step Can Use More Than One Model" (jpts45qf), the same plan saved under the harness namespace; plans cannot be renamed yet.
