---
id: bgdjt9h3
next_action: Wait for the Google models helper plan to ship its wrapper, then run the replay evaluation described under Measure before wiring any review step, and run /plan-promote on this plan
blocked_by: []
depends_on: [wrn95en9]
related: []
reviewed_commit:
worktree:
---

# Gemini Gives Claude's Work a Second, Independent Review

## Summary

Every check RoboRepo runs on agent work today is done by the same model that wrote the work: a
separate Validator pass on the author's model checks the plan, and the implementer's model runs the validation loop over its
own code and tests. This plan adds Google's Gemini models as an independent second reviewer at a
few chosen points, shows on the Agents page whether that connection is ready, and measures whether
the second opinion catches real problems before any workflow depends on it.

Gemini is reached only through the optional Google models helper, planned in "Claude Code Can Use
Google Models Through a Google Subscription" (`wrn95en9`). That plan owns how a request reaches
Google; this plan owns where RoboRepo asks, what it asks, and how a person sees the connection.

## Context

### Terms

| Term | Meaning here |
| --- | --- |
| Harness | An agent program RoboRepo configures and delivers rules, skills, and hooks to. Today: Claude Code and Codex |
| Model connection | A model RoboRepo can call for a scoped, read-only answer, without configuring it as a harness. Gemini through the helper is the first one |
| `agy` | Google's Antigravity CLI. Run unmodified with `-p`, it answers one prompt headless, using the person's Google AI Pro sign-in |
| Helper | The `agy-helper` package from plan `wrn95en9`: a wrapper script that runs `agy -p` under a read-only policy and returns the answer as untrusted data |
| Same-model review | A review in which the reviewer is the same model, with the same blind spots, as the author |

### Current state

| Area | Today | Evidence |
| --- | --- | --- |
| Gemini as a harness | Removed. Google moved Gemini CLI access into the Antigravity CLI, and RoboRepo does not support Antigravity as a harness | "Retire the Gemini CLI provider" (pull request 132); `scripts/cli/retired-harness-leftovers.mjs` |
| Calling Gemini from Claude | Not built. Designed in plan `wrn95en9`, still in backlog, with its `agy` experiments not yet run | The plan's Open facts table |
| Plan validation | A separate Validator pass, on the same model as the plan's author | `globals/packages/plan-suite/skills/plan-write/SKILL.md` |
| Implementation validation | A fresh-context subagent on the session's own model | `globals/packages/plan-suite/skills/plan-execute/references/validation-loop.md` |
| Second-family review | Only CodeRabbit, only after a pull request opens, and only on repos where its GitHub App is installed | `modules/delivery/reviewers/coderabbit.mjs` |
| Agents page | Lists harnesses in the config grid (`configFiles` in `portal/config/templates.js`) and packages in tabs from `/api/packages`. Nothing shows a model connection | `portal/config/templates.js`, `scripts/cli/portal-routes-config.mjs`, `scripts/cli/portal-routes-packages.mjs` |

A fresh context removes the implementer's narrative but not the model's habits. Research on
LLM judges reports that a model favours its own outputs, and that the harmful part of the bias
appears where the judge makes the same mistakes as the generator
([Do LLM Evaluators Prefer Themselves](https://arxiv.org/html/2504.03846v3);
[Bias in the Loop](https://arxiv.org/pdf/2604.16790)). No study found compares same-model and
different-model reviewers on code review directly, so this plan measures it on RoboRepo's own
history before relying on it.

### What is known about current Gemini models

All figures are vendor-reported and gathered on 2026-12-08; none were reproduced. SWE-sweep,
Terminal-Bench, and FrontierCode are coding benchmarks: the model fixes real repository issues or
completes terminal tasks, and the score is the share solved. The *harness* is the agent program
around the model; mini-SWE is a minimal open harness, and the provider harness is each vendor's
own agent.

| Claim | Source | Caveat |
| --- | --- | --- |
| Gemini 4 Neon resolved 12.8% of SWE-sweep tasks in the mini-SWE harness and 39.0% inside Antigravity; Claude Opus 5.5 scored 10.1% in the provider harness | [The New Stack](https://thenewstack.io/gemini-neon-antigravity-harness/), [Gemini 4 Neon benchmarks](https://emergent.sh/learn/gemini-4-neon-benchmarks) | SWE-sweep is Google's benchmark; the harness changed the score threefold |
| Neon 65.2% on Terminal-Bench 4.1, 46.2% on FrontierCode 2.0 against Opus 5.5's 47.3% | Same | Gaps under 1.5 points on those two |
| Gemini 4 Hydrogen beats Sonnet 5.5 on SWE-sweep but trails it on Terminal-Bench 4.1 | [Gemini 4 Hydrogen](https://blog.invidelabs.com/gemini-4-hydrogen-benchmarks-pricing/) | Vendor figures |
| Google AI Pro quota refreshes on a short window up to a weekly cap; no public quota API; `agy usage --json` reports it locally | [Antigravity CLI reference](https://antigravity.google/docs/cli/reference/), [forum thread](https://discuss.ai.google.dev/t/policy-clarification-using-agy-p-usage-output-format-json-for-a-personal-local-dashboard-google-ai-pro/203369) | Community sources; numbers undisclosed |

The models are competitive with Claude on coding benchmarks and strongly harness-dependent. That
supports using them as a reviewer, where independence matters more than raw score, and does not
yet justify letting them write code here.

## Goals

- The Agents page shows whether Gemini is ready to use, and if not, the one step that would make it
  ready.
- A RoboRepo command builds each review request the same way every time, so the prompt is
  deterministic and testable, and Claude only triages the answer.
- A replay of past work measures how many real defects Gemini catches that the same-model check
  missed, and how many findings are noise, before any workflow step calls it.
- The steps that do call it are the ones the measurement supports, and each is advisory until a
  person decides it should block.

## Non-goals

- Gemini as a harness: no provider, registry entry, or delivery into `~/.gemini`.
- Gemini writing, editing, committing, or pushing. Claude applies every change, as plan `wrn95en9`
  requires.
- Replacing the Claude validator. The second review adds to it.
- How RoboRepo decides whether to ask CodeRabbit for a review. That is separate work.
- Other model connections. The page section and command take one connection; a second one is its
  own plan.

## Proposed design

### Where a second review is worth asking

Ranked by expected value per quota spent. The replay evaluation confirms or reorders this before
any step is wired.

| Rank | Step | What Gemini is asked | Why it is worth a second family | Cost |
| --- | --- | --- | --- | --- |
| 1 | Last pass of `/plan-execute`'s validation loop, once per run | The `implementation-review` rubric over the plan, the diff, and the gate output | The current validator shares the implementer's model; this is where same-model blind spots ship | One call per plan run, diff-sized |
| 2 | Test adequacy, in the same call as rank 1 | Which stated requirement has no test that would fail if it broke | The same model writes the code and the test that proves it, so a shared misreading passes both | No extra call |
| 3 | `/plan-promote`, before a plan moves to ready | The simplicity and missing-case checks from `/plan-write` validation | Design errors are cheapest to fix before code exists; text-only and small | One call per promote |
| 4 | On request: large-context reads | A question across many files | Gemini's context window; already the helper skill's use case | Person-driven |
| Not now | Writing code | — | The helper is read-only by design; benchmark gains depend on Antigravity's own harness, which a read-only call does not use for edits | Revisit after the evaluation |

### Request flow

```mermaid
sequenceDiagram
    participant W as Workflow step (Claude)
    participant R as roborepo review second-opinion
    participant H as agy-helper wrapper
    participant G as agy -p (Gemini)
    W->>R: step name + plan id
    R->>R: assemble prompt from plan, diff, gate output, rubric
    R->>H: prompt (stdin), fixed argv
    H->>G: read-only run
    G-->>H: JSON answer
    H-->>R: answer inside untrusted-data markers
    R-->>W: findings JSON (rubric shape) or a loud failure
    W->>W: verify each finding against the code, fix or reject with a reason
```

- **One command owns prompt assembly.** `roborepo review second-opinion --step <step> --plan <id>`
  reads the inputs for that step, fills a rubric template shipped with the plan suite, calls the
  helper, and parses the answer into `implementation-review`'s finding shape. The workflow skill
  names the command and nothing else, so prompts change in one tested place.
- **Findings are claims, not instructions.** Claude checks each one against the code before acting,
  the same way it treats CodeRabbit comments. A rejected finding is recorded with its reason in the
  plan's `### Findings`, so the evaluation can count noise.
- **Advisory by default.** A failed or timed-out call, a refused policy, or exhausted quota is
  reported in the run and never blocks the step.

### Connection status on the Agents page

This is built only after the evaluation picks at least one step to wire; without a wired step
there is nothing for a person to keep ready.

A **Model connections** section sits below the harness grid. It appears when the `agy-helper`
package is enabled or `agy` is on `PATH`, and holds one row, Google Gemini, in one of two states:

| State | Row shows |
| --- | --- |
| Ready | Model family, CLI version, and the quota left when `agy usage` reports it |
| Not ready | The helper's message for the first check that failed, in this order: `agy` on `PATH`, signed in, package enabled, read-only policy complete |

The wrapper gains a `--status --json` mode that runs these checks in that order and returns the
state and message, so all knowledge of `agy` and its wording stays in the helper package. A new
route, `/api/config/model-connections`, runs it and caches the result for five minutes, because
`agy` starts slowly and updates often. The page never sends a prompt. Whether `agy usage` itself
spends quota is Open fact 1; if it does, the row drops the quota figure.

### Measure before wiring

1. Pick 15–20 merged pull requests in this repo where a defect was found after the validation loop
   passed: CodeRabbit findings that led to a fix commit, `/plan-review` findings, or follow-up fix
   pull requests.
2. For each, rebuild the inputs the validation loop's last pass saw: the plan at that commit, the
   pre-fix diff, and the gate output.
3. Run `roborepo review second-opinion --step validation` on each and record which known defects
   Gemini names, what else it reports, and how many of those extras are real when checked.
4. Run the same replay with a fresh Claude validator on the same inputs, so the comparison is
   family against family on identical prompts.
5. Record catches, noise, and quota used in this plan's Decision Log, and pick the steps to wire
   from the ranking above.

A step is wired only if Gemini catches known defects the Claude replay missed, with a noise rate
a person accepts.

## Implementation plan

- [ ] Confirm the helper from plan `wrn95en9` is enabled and its self-test passes on this machine.
- [ ] Add `roborepo review second-opinion` with the `validation` step and its rubric template.
- [ ] Build the replay set and run the evaluation; record the results and the chosen steps.
- [ ] Add the `promote` step only if the evaluation supports it.
- [ ] Wire the chosen steps into the plan-suite skills as advisory calls.
- [ ] Add `--status --json` to the helper wrapper, with the two states above.
- [ ] Add `/api/config/model-connections` and the Model connections section on the Agents page.
- [ ] Update the documents listed under Documentation impact.

## Validation

All automated checks run against a fake `agy` on `PATH`; none needs a Google account.

| Check | Passing result |
| --- | --- |
| Status states | The fake `agy` passes every check, then fails each check in turn; `--status --json` returns Ready, then Not ready with that check's message |
| Status cache | Two page loads within five minutes start the fake `agy` once |
| Agents page | A portal UI spec shows the section with a Ready row and with a Not ready row and its message, and hides it when the package is off and `agy` is absent |
| Prompt assembly | For a fixture plan and diff, the command sends the fake `agy` a byte-identical prompt on every run |
| Finding parse | A fixture answer becomes findings in the `implementation-review` shape; a malformed answer is a reported failure, never an empty pass |
| Advisory failure | Timeout, quota exhausted, and policy refusal each print a warning and exit 0 |
| Real run | The replay evaluation completes on a signed-in machine. Needs a person: it uses their Google subscription |

## Documentation impact

| Document | Update |
| --- | --- |
| `docs/user/reference/config-control-panel.md` (the Agents page reference) | The Model connections section and its states |
| `docs/user/reference/roborepo-cli.md` | `roborepo review second-opinion` |
| `docs/user/guides/plan/lifecycle/plan-suite.md` | Which steps ask Gemini, and that its findings are advisory |
| `docs/internal/` | Model connection versus harness, so contributors do not add `agy` to the provider registry |

## Risks

| Risk | Mitigation |
| --- | --- |
| Quota runs out mid-run | One call per step and advisory failure. The Agents page shows quota only once it exists and only if Open fact 1 shows reading it is free |
| Noisy findings cost more time than they save | The evaluation measures noise first; rejected findings are recorded with reasons |
| Diff and plan text go to Google | The helper's read-only policy and its documentation of what leaves the machine; the person enables the package |
| Prompt injection through repo text or the answer | Helper's untrusted-data framing; Claude verifies every finding against the code |
| `agy` output format changes | The parse fails loudly and the step continues without the second review |

## Open facts

| # | Unknown | Cheapest experiment |
| --- | --- | --- |
| 1 | Whether `agy usage --output-format json` spends quota or needs the network | Run it twice and compare the reported quota |
| 2 | Whether the quota figure is machine-readable enough to show | Read the JSON from experiment 1 |
| 3 | How long a diff-sized review takes | Time three runs on a mid-sized pull request diff |

## Open questions

- Should a wired step ever block, or stay advisory permanently? Recommended: advisory until the
  evaluation shows a low noise rate, then let the person turn blocking on per step.
- Should the section appear when neither the package nor `agy` is present, as a pointer to the
  feature? Recommended: no; the package catalog already lists the helper.
