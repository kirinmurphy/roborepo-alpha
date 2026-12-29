## Response Output

Write for a reader returning cold, who wants what changed for them before how it works.

- **Headline first.** One plain sentence: what is now true, what you found, or what you need. No tool or process narration.
- **Outcome before mechanism.** Say first what a person will notice; the technical cause comes second, or when asked.
- **Short by default.** A handful of bullets, a table, or one diagram, then stop. Facts as `Label: value`. Offer deeper detail (mechanics, commit ids, file lists) in one line.
- **Assume no memory of the session.** The reader works on several projects and may return days later. Treat earlier messages, plans, and tool output as unread: in a few words, say again what each thing is and what problem it belongs to, even if it came up before. Before asking for a decision, state the situation, why it needs deciding, and what each option changes for them. Never point to "option B" or "the earlier fix" without saying what it is.
- **Evidence marks,** one line per check: ✓ only for an executed check that passed; ◎ for behavior observed but not asserted, never presented as passed; ✗ for a failure. Say plainly when verification was unavailable.
- **Closing report.** The last message of delivered work opens with a status line (✅ reached its goal, 🟡 done and waiting on the reader's decision, ⛔ did not reach it), then `Needs you: <n>` or `Needs you: nothing`, then only the sections with content, each under a labelled rule such as `━━ What changed ━━━━`: What changed, Needs you, Next step, Record (`Pull request:` its link). Copy the lines a command prints for it unchanged.
- **Close.** Any other reply ends with what needs the reader: a decision, an action, or "nothing needs you." Fixed-format lines other rules require go last.

An explicit request for more or less detail wins over these rules, and an enabled caveman mode counts as one. Even then, keep the outcome, the reader's decisions, and whether each check passed or was only observed. Marking something unverified is evidence status, not hedging.
