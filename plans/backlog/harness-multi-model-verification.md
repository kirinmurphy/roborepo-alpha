---
id: jpts45qf
next_action: Run the read-only experiments under Open facts for Claude and Codex in a scratch folder, record the flags that work, then run /plan-promote on this plan
blocked_by: []
depends_on: []
related: [wrn95en9, 0jped168]
reviewed_commit:
worktree:
---

# Choose Which Model Works, Which Reviews, and Which Researches

## Summary

Every check RoboRepo runs on agent work today is done by the same model that wrote the work. This
plan adds three model settings on the Agents page: the **primary** model that plans, writes, and
makes the final check; a **second opinion** that independently reviews plans and finished work; and
a **research** model for large reads across many files. The second opinion defaults to a model from
another family, runs in the background, and never blocks a step. The person can name other models
in any request.

The plan starts with read-only delegation, where practitioner reports show the clearest benefit.
Handing implementation to another model is a later plan.

## Context

### Terms

| Term | Meaning here |
| --- | --- |
| Harness | An agent program RoboRepo configures and delivers rules, skills, and hooks to. Today: Claude Code and Codex |
| Model family | Models from one vendor: Claude (Anthropic), GPT through Codex (OpenAI), Gemini (Google). Models in one family share training and blind spots |
| Model connection | A way RoboRepo can run one read-only prompt on a model and read its answer, without that model editing anything |
| Primary model | The model the person's session runs on. It plans, writes code, and makes the final check |
| Second opinion | A model asked to review a plan or finished work independently, ideally from another family |
| Research model | A model asked a question that spans many files, so the primary model does not spend its own context reading them |

### Current state

| Area | Today | Evidence |
| --- | --- | --- |
| Plan validation | A separate Validator pass, on the same model as the plan's author | `globals/packages/plan-suite/skills/plan-write/SKILL.md` |
| Implementation validation | A fresh-context subagent on the session's own model | `globals/packages/plan-suite/skills/plan-execute/references/validation-loop.md` |
| Cross-family review | Only CodeRabbit, only after a pull request opens, and only on repos where its GitHub App is installed | `modules/delivery/reviewers/coderabbit.mjs` |
| Claude headless | `claude -p` with `--output-format`, `--permission-mode`, `--disallowedTools`, and `--model` is installed | `claude --help` on this machine |
| Codex headless | `codex exec` with `--sandbox read-only`, `--output-schema`, `--json`, and `--model` is installed. Codex is a supported harness | `codex exec --help`; `scripts/harnesses/registry.mjs`, `scripts/harnesses/codex/index.mjs` |
| Gemini | Not reachable. The read-only `agy` helper is planned in "Claude Code Can Use Google Models Through a Google Subscription" (`wrn95en9`), in ready | That plan |
| Agents page | Lists harnesses in the config grid (`configFiles` in `portal/config/templates.js`) and packages in tabs. Nothing lists models or model settings | `portal/config/templates.js`, `scripts/cli/portal-routes-config.mjs`, `scripts/cli/portal-routes-packages.mjs` |

Two families are reachable today without new installs, and Gemini arrives with the helper.

### What practitioners report

From a practitioner research summary the person gathered on 2026-12-09. None of it was reproduced
here, the samples are small, and most reports cover Claude Code with `agy`, few cover Codex.

| Finding | Source | What this plan takes from it |
| --- | --- | --- |
| Independent cross-model review found real bugs (five in one benchmark), while pairing two agents on small implementation tasks improved nothing | Developer reports on Reddit | The second opinion comes first; implementation delegation waits |
| Final verification works best done by the primary agent | Same summary's task table | The primary model keeps the final check; the second opinion adds to it |
| Small tasks cost about the same Claude tokens with or without delegation; checking delegated work can cost more than it saves | Developer reports on Reddit | Only large jobs are delegated; routine validation passes stay with the primary model |
| On one bug-fix task, Claude Code took 33.5 s, Codex 44.1 s, and `agy` 383.5 s, all passing 16/16 tests; another benchmark measured Gemini at 126 s against Claude's 23 s | WPS benchmark, 2026-12-07; a Reddit benchmark | Second-opinion calls run in the background and once per plan run |
| A "read-only" review modified files, and six of nine delegated calls failed in one setup | A Reddit report | Every call runs on a snapshot of the repo, which is checked for changes afterwards |
| Google permits calling unmodified `agy` from Claude Code or Codex, as a subagent, or wrapped in MCP, for individual use | [Antigravity FAQ](https://antigravity.google/docs/faq/) | The helper plan's route stays allowed |

Research on LLM judges points the same way: a model favours its own outputs, most harmfully where
it shares the author's mistakes ([Do LLM Evaluators Prefer Themselves](https://arxiv.org/html/2504.03846v3);
[Bias in the Loop](https://arxiv.org/pdf/2604.16790)). No source compares same-family and
cross-family reviewers on RoboRepo's kind of work, so this plan measures that on its own history.

## Goals

- The Agents page shows the primary model of each harness, and lets the person choose the second
  opinion and research models from the connections that are ready.
- One command sends a read-only job to the chosen model, or to models named in the request, and
  returns each answer labelled with its model and family.
- `/plan-promote` and `/plan-execute` ask the second opinion once per run, in the background, and
  save its findings for the next step without blocking either one.
- When the second opinion is in the same family as the harness the work was done in, or switched
  off, the step's report says the check was same-family.
- A replay of past work measures what each second-opinion model catches, its noise, and its time and
  token cost before defaults are suggested.

## Non-goals

- Delegating implementation to another model. That needs its own session in its own worktree and
  the primary model re-running the tests; it is a later plan once the replay gives a reason.
- Changing a harness's model from the Agents page. The primary row shows what each harness's own
  settings say.
- Per-repo model settings, fallback models, or effort levels.
- Blocking a step on another model's findings.
- New harnesses: Gemini stays a model connection, through plan `wrn95en9`.
- How RoboRepo decides whether to ask CodeRabbit for a review. That is separate work.

## Proposed design

### The three settings

| Setting | Chosen how | Used for | Default |
| --- | --- | --- | --- |
| Primary | Read from each harness's own settings, shown only | Planning, writing, every validation-loop pass, and the final check | Whatever the harness runs |
| Second opinion | A ready connection, or Off | One review of the plan at `/plan-promote` and of the finished work at `/plan-execute` | The first ready connection from a family other than Claude's, since Claude Code is RoboRepo's default harness |
| Research | A ready connection, or Same as primary | Questions across many files, on request or when the skill judges the read large | Same as primary |

A request in chat ("have Codex and Gemini review this too") overrides the settings for that
request only.

The author's family is the family of the harness the calling session runs in: Claude Code means
Claude, Codex means GPT. A second opinion from that same family is reported as same-family, whatever
model name either side uses.

### Model connections

Each connection is a small adapter that runs one read-only prompt and returns the answer as
untrusted data.

| Connection | Family | Read-only run | Ready when |
| --- | --- | --- | --- |
| `claude` | Claude | `claude -p` with edit, write, and shell tools disallowed and JSON output; exact flags from Open fact 1 | `claude` on `PATH` and signed in |
| `codex` | GPT | `codex exec --sandbox read-only --output-schema <file> --json` | `codex` on `PATH` and signed in |
| `gemini` | Gemini | The wrapper from plan `wrn95en9`, with its `--json` form | That package is enabled and its preflight passes |

A connection may name a model inside its family (`codex:<model>`), passed through `--model`.
Adapters never pass a flag that skips the tool's own permission checks, and pass no `-c` config
overrides to `codex exec`, which the protected-branch push hook denies for some keys.

**Snapshot and guard.** `roborepo ask` never runs a model in the person's checkout. It makes a
snapshot: a local `git clone` of the repo into a temporary folder, with the checkout's uncommitted changes applied: changed and unignored untracked files copied over it, and files deleted in the checkout removed. Staging is not reproduced; every change appears unstaged. The snapshot is a real Git repo, so
`git diff`, `git log`, and `codex exec` work in it. The model runs there, and `roborepo ask`
compares the snapshot's `HEAD` and file hashes before and after. Any difference makes that result
an error naming the changed paths. The person's own tree is never
shared, so the primary model can keep working while a background review runs. The `gemini`
wrapper takes its own snapshot the same way, so `roborepo ask` skips its copy for that connection.

### Asking

```mermaid
sequenceDiagram
    participant S as Skill or person
    participant A as roborepo ask
    participant C as Connection adapter
    participant M as Model CLI (read-only)
    S->>A: prompt file + --as second-opinion | research, or --models list
    A->>A: resolve the setting or list to connections, make the snapshot, record its state
    loop each connection
        A->>C: prompt + snapshot folder
        C->>M: read-only run inside the snapshot
        M-->>C: answer
        C-->>A: answer in untrusted-data markers, or a failure
    end
    A->>A: compare the snapshot with its recorded state
    A-->>S: one labelled result per connection, with time and usage when reported
    S->>S: verify each claim against the code, then act or reject with a reason
```

- **`roborepo ask`** takes a prompt file and either `--as <setting>` or `--models <list>`. With
  `--save <folder>` it also writes each result there, so a background run's answer survives the
  session that started it. A failed, timed-out, or quota-limited connection is reported and the
  others still return.
- **`roborepo review --step <plan|work> --plan <id> [--models <list>]`** builds the prompt for a
  plan-suite step from the plan, the diff, the gate output, and a rubric template, then calls
  `roborepo ask --as second-opinion` unless `--models` is given, saving to the plan's scratch
  folder (`roborepo scratch <plan id>`). Prompt assembly lives in one tested place, so every model
  sees the same prompt.

### Where workflows use it

| Step | When | What happens to the answer |
| --- | --- | --- |
| `/plan-promote` | Once, started in the background when promote begins | If it finishes before the promote report, findings are shown beside it and any the person accepts become plan edits; otherwise the report says it is still running, and `/plan-execute` reads the saved result before starting |
| `/plan-execute` | Once, started in the background after the validation loop's last commit | If it finishes before submit, findings are triaged like validator findings, without blocking; otherwise `/plan-review` reads the saved result |
| `/plan-review` | Reads the saved result if `/plan-execute` did not | Each finding is checked against the code and recorded in `### Findings` with its resolution |

Validation-loop passes stay with the primary model: they run many times per plan and small jobs gain
nothing from delegation.

### The principle in rules and skills

A short shared rule says: when reviewing or evaluating work, include the second opinion where one is
set; delegate only large jobs; treat every answer as a claim to check against the code; and say so
in the report when the check was same-family. The plan-suite skills cite the rule at the steps
above rather than repeating it. The rule advises and never blocks.

### Agents page

A **Models** section below the harness grid:

| Part | Shows |
| --- | --- |
| Connections | One chip per connection: Ready, or Not ready with the adapter's message for the first failed check |
| Primary | Each harness and the model its settings name, read-only |
| Second opinion | A select of ready connections, plus Off; a notice naming each harness whose family it shares, such as "Same family as Claude Code" |
| Research | A select of ready connections, plus Same as primary |

Settings live in RoboRepo's own settings store, written from this page or `roborepo models set`.
Status comes from each adapter's `--status` check through `/api/config/model-connections`, cached
for five minutes because the CLIs start slowly. The page never sends a prompt.

### Measure before suggesting defaults

1. Pick 15–20 merged pull requests in this repo where a defect was found after the validation loop
   passed: CodeRabbit findings that led to a fix commit, `/plan-review` findings, or follow-up fix
   pull requests.
2. For each, rebuild what the validation loop's last pass saw: the plan, the pre-fix diff, and the
   gate output.
3. Run `roborepo review --step work --models <connection>` once per connection on the same inputs.
4. Record per connection: known defects named, other findings and how many are real, time, and the
   token or quota usage each CLI reports.
5. Record the results in this plan's Decision Log and set the default second opinion from them.

## Implementation plan

- [ ] Run Open facts 1–3 and record the read-only flags and status checks for `claude` and `codex`.
- [ ] Add the `claude` and `codex` adapters, each with a run mode and a `--status` mode.
- [ ] Add `roborepo ask` with `--as`, `--models`, and `--save`, running each model on a snapshot
      with the guard.
- [ ] Add `roborepo review --step plan|work` and its two rubric templates.
- [ ] Build the replay set and run the evaluation with `claude` and `codex`; record the results.
- [ ] Add the settings store, `roborepo models set`, and the default second-opinion choice.
- [ ] Add the shared rule, and the second-opinion calls in `/plan-promote`, `/plan-execute`, and
      `/plan-review`.
- [ ] Add `/api/config/model-connections` and the Models section on the Agents page.
- [ ] Add the `gemini` adapter once plan `wrn95en9` ships its wrapper, and rerun the replay with it.
- [ ] Update the documents listed under Documentation impact.

## Validation

All automated checks run against fake `claude`, `codex`, and `agy` executables on `PATH`; none needs
an account.

| Check | Passing result |
| --- | --- |
| Read-only argv | Each fake records its argv and working directory: both run inside the snapshot; `codex` gets `--sandbox read-only` and no `-c`; `claude` gets the disallowed-tools list; neither gets a permission-skipping flag |
| Snapshot is a repo | Inside the snapshot, `git rev-parse HEAD` matches the checkout and `git status` lists the checkout's uncommitted changes, deletions included |
| Snapshot and guard | A fake that writes a file turns the result into an error naming it; the person's checkout is unchanged, and an edit made in the checkout during the run is not reported |
| Resolution | `--as second-opinion` runs the connection the settings name; `--models` overrides it; Off runs nothing and reports same-family |
| Partial failure | One fake times out and one answers; the output reports the failure and the answer, exit 0 |
| Saved result | With `--save`, a result written during a background run can be read from that folder after the starting process exits |
| Same-family notice | Called from a Claude Code session with the second opinion set to `claude`, `roborepo review` output says the check was same-family; set to `codex`, it does not |
| Prompt assembly | For a fixture plan and diff, every connection receives a byte-identical prompt on every run |
| Output framing | Every answer is inside untrusted-data markers, including one that contains the marker text |
| Status | Each fake passes, then fails each check in turn; `--status` returns Ready, then Not ready with that check's message |
| Agents page | A portal UI spec shows the connection chips, the read-only primary row, and the two selects; a select change persists across reload; the same-family notice appears when expected |
| Rule text | The shared rule passes the repo's rule content and size checks |
| Real run | The replay evaluation completes with real accounts. Needs a person: it uses their subscriptions |

## Documentation impact

| Document | Update |
| --- | --- |
| `docs/user/reference/config-control-panel.md` (the Agents page reference) | The Models section, connection status, and the three settings |
| `docs/user/reference/roborepo-cli.md` | `roborepo ask`, `roborepo review`, `roborepo models set` |
| `docs/user/guides/plan/lifecycle/plan-suite.md` | Where the second opinion runs and that its findings are advisory |
| `docs/internal/` | Model connection versus harness, so contributors add an adapter rather than a provider |

## Risks

| Risk | Mitigation |
| --- | --- |
| Delegation costs more tokens than it saves | Only one second-opinion call per step and large research reads; the replay records cost per connection |
| Slow models hold up work | Background runs at both steps; results saved for the next step to read |
| A read-only run changes files | Models run on a snapshot; the guard reports any change by path, and the person's tree is never exposed |
| Noisy findings cost more time than they save | The replay measures noise per connection before a default is suggested |
| Diff and plan text go to each vendor, including Google, which receives none today | The person enables each connection; the Agents page shows which are on; the helper documents what leaves the machine |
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

- Should the primary row become editable, writing each harness's model setting? Recommended: not in
  this plan; same-family detection uses the harness, so the row is for information only.
