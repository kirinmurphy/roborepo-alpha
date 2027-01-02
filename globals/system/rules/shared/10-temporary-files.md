## Temporary Files

Write temporary files in one of two places, never in the checkout or straight into `/tmp`:

| What you are writing | Where | Removed |
| --- | --- | --- |
| A throwaway file in Claude | The session scratchpad Claude names | By Claude |
| Anything else temporary: throwaway files in Codex, notes for a later session, a long investigation's intermediate results | The folder `roborepo scratch <name>` prints; `<name>` is the plan id or a short topic | By a later `roborepo scratch` call: once unchanged for 14 days, or sooner, oldest first, while the store is over 500 MB; a folder changed in the last hour is never removed for size |

Reach the scratch folder through the shell, where the sandbox allows it. For an empty folder, run
`roborepo scratch <name> --fresh`: it prints a new one inside `<name>` each call. Never empty or
delete a scratch folder to reuse it, and never delete a folder through a variable (`rm -rf "$S"`):
the push guard refuses that delete in a protected checkout or outside the sandbox. Screenshots go through `roborepo browser`; anything that must
outlive the work belongs in the plan or the repo.

A script longer than a line or two (an edit script, a probe) goes in a file in one of these places,
created with your file-writing tool in its own step, then run by its path. Do not write it with a
heredoc, in the call that runs it or into `python3 -` or `node -`: the push guard cannot tell a
heredoc's text from commands, so it refuses one that mentions a push or a command that can change
permissions, such as `roborepo update`, or unbalances its quotes. A script never
pushes to a hosted remote: the guard does not read script files, so that push stays a plain `git push`
command where it can check it. A push into a throwaway repo on this machine is the reverse: the guard
refuses it as a command, and it runs without approval from a script file, inside the sandbox. For
a new one: commit on `main` in the work repo, run `git clone --bare <work> <remote>`, then push a
feature branch.

When a skill writes its output to a default folder in the home directory (a security audit's
`~/security-audit-skill/<repo>/run-<N>`, say), give it a `roborepo scratch <name>` folder instead,
unless the user names one. A folder outside the repo and the temporary locations prompts on every
read and write, and subagents that skill starts prompt too.
