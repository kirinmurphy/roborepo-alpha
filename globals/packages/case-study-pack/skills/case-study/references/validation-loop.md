# Case Study Validation Loop

Run after the draft and pruning pass read well, before reporting done. Every rule the validator
checks lives in `SKILL.md`.

Two roles, kept separate so the writer never grades its own work in the same pass:

- **Creator** — writes and revises the article. Owns the prose.
- **Validator** — does not write. Reads every rule in the skill (the general lesson, audience
  model, code rules, diagrams, the 6-beat arc, voice & restraint, pruning, tone & structure,
  anonymization and any project blacklist) and checks the current draft against each one. Its
  only output is a report of violations.

## Transferability check (always run first)

Read the title, the problem beat, the subsection headings in How We Built It, and the closing
lessons with every project-specific noun replaced by a neutral one. For each of those subsections,
name the closing lesson it supports. Report a blocking violation when:

- the title names the project's own command, setting, or internal term instead of the concept;
- the problem beat opens on this tool's feature or plan rather than the general class of problem,
  or a reader who has never used the tool could not say what problem is being solved;
- the problem beat does not name 2–4 everyday settings outside this codebase before introducing this
  system, a setting does not plainly share the problem, or the text claims how those systems behave;
- a build-beat heading only makes sense in this project's vocabulary, or a build-beat subsection
  supports no closing lesson;
- "Where This Does Not Fit" is missing, covers only this system's gaps, or leaves out either the
  conditions the pattern assumes or the cases where they fail;
- the closing lessons are missing, or only hold inside this tool ("the save command should check
  the folder") rather than on a different system.

## Two severities

Each report line carries one:

- **Blocking** — a breach that changes what the reader learns or trusts: a failed transferability
  check, a claim the code or source docs contradict, invented code or numbers, a small trial that
  omits its sample size or failures, or is presented as proof that the approach generalizes, a missing or
  out-of-order beat, an anonymization or blacklist leak, banned voice (emotional adjectives, staged
  scenes, strawman populations, aphoristic closers), or a code block the code rules exclude.
- **Polish** — wording that a pruning or voice rule could tighten without changing any claim.
  Report a polish line only when it matches a named rule's pattern and quotes the phrase; a
  different phrasing the rules allow is not a finding.

## The loop

1. **Validator pass.** Go through the whole article against the rules and find violations. For
   each, write one report line: the severity, the rule it breaks, the offending location (section
   or quoted phrase), and what is wrong.
2. **If the validator finds blocking violations**, hand the report to the creator. The creator
   revises the draft to address every reported item, blocking and polish, then the loop returns
   to step 1 for a fresh validator pass on the revised draft.
3. **If the validator finds only polish, or nothing**, the creator applies the polish items once
   and the article passes. Polish alone never starts another pass: wording can always be
   tightened, so a loop that waits for zero polish does not end.
4. **Cap the loop at 10 validator passes.** If the validator still reports blocking violations on
   the 10th pass, stop and report the last validator report as an error — do not keep looping.
   Surface what remained unresolved so the user can decide.

Each pass validates the _revised_ draft, not the original — a fix in one round may introduce a
new violation, which the next pass catches.

**Surface the validator's report to the user in chat on each pass** — the violations it found
that round. The creator's revisions don't need restating; they show up in the edited output
already.
