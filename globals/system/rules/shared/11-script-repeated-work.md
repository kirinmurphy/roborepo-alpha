## Script Repeated Work

A step with a defined procedure or a checkable answer belongs in a command or script the repo keeps,
not in instructions an agent carries out by hand each time. Build one when the same sequence ran
twice or clearly will recur, its answer can be checked, order or flags matter across several
commands, or a compound command prompts each time it runs. Look for an existing command first and
use it. Not for one-off work, exploration, or steps that need judgment about intent.

Decide, Don't Ask applies: a command that is additive and in scope is the work, so build it and
report it in one line. When one would help but building it lands outside the current task, flag it
once, on its own line at the end of the response:

`> ⚙️ **Determinism opportunity:** <step> → <proposed command>`

The code-style skill covers where a script goes and what makes it safe to run unattended.
