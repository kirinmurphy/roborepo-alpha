# RoboRepo Project Goals

## Purpose

This page states what RoboRepo is for. Every plan, feature, rule, and hook is judged against it:
work that serves no goal here is a candidate to drop, and work that serves one names it.

The goals are the owner's. Goals 1 to 6 come from daily use: one developer running many agent
sessions across several repos, machines, and harnesses. Goal 7 opens the same tool to other
developers.

Last reviewed: December 3, 2026.

## Goals

| # | Goal | The test |
| --- | --- | --- |
| 1 | **Portable.** The same experience on any machine, any operating system, and any harness. | Supporting a new harness means adding one provider. No platform code changes, and nothing is re-engineered. |
| 2 | **One view of the work.** A live status of everything in flight: plans, repos, worktrees, open sessions. | One place answers "what is on my plate" without opening a harness. |
| 3 | **Configuration in view and under control.** See which tools and settings each harness is using, and choose what goes into each. | For any harness and repo, the active config is visible and every piece can be switched from one place. |
| 4 | **Autonomous agents.** Agents work unattended and reach the user only for a decision. | A person is interrupted for a choice between real alternatives, an approval, or an action that cannot be undone, and for nothing else. |
| 5 | **Measured activity.** Agent activity is monitored to find where tokens and effort are wasted. | A change to config or workflow can be judged by its measured effect. |
| 6 | **Deterministic workflow outside the agent.** Procedure lives in code. Models do the work that needs reasoning and orchestration, and only that. | A step with a defined procedure or a checkable answer is a command or a hook, not instructions a model performs. |
| 7 | **Adoptable by others.** A developer other than the owner can install RoboRepo, set it up, and get the same value from it. | A new user on a clean machine reaches a working setup from the published install and first-run steps alone, without the owner's help. |

Goal 6 has two reasons. Code produces the same result under every model and harness, and a model
spends no tokens on work a script can do.

Goal 7 is the goal behind first-run onboarding, public release channels such as npm and Homebrew,
and sharing packages between users.

## Sorting a step: code, model, or person

Goals 4 and 6 together give a rule for where any step of a workflow belongs.

| The step | Belongs to |
| --- | --- |
| Has a defined procedure or a checkable answer | Code: a command, a hook, a test |
| Needs design, implementation, or a judgement on findings | The model |
| Sets scope, weighs a tradeoff, approves, or cannot be undone | The user |

A new rule, skill step, or review pass is sorted with this table before it is written. Text that
tells a model to perform a procedure is a sign that the step belongs in code.

## Using this page

- A plan names the goal it serves. A plan that serves none is archived, unless the owner first
  changes the goals on this page.
- When two approaches serve the same goal, prefer the one with fewer steps that need a person
  (goal 4) and less procedure in prompts (goal 6).
- The [Friction Reduction Ledger](friction-reduction-ledger.md) tracks progress on goal 4.
  [Harness Provider Interface](harness-provider-interface.md) owns the contract behind goal 1.

## Non-goals

- **A competing skill platform.** RoboRepo is the control plane around shared agent configuration:
  a thin orchestration and parity layer. It does not replace a harness's native skill or plugin
  manager.
