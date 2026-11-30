# Saving a Skill From a Session

Turn something the user and agent worked out in this session into a skill the user owns. The skill
is saved as a package in the user's **Local** packages (the workspace folder RoboRepo lists as
"Workspace" on the Agents page). Local packages are used in place: the saved files are the version
in use, and later edits take effect without installing or updating anything.

## Steps

1. **Distill the skill.** From the session, write down:
   - an id: lowercase letters, digits, and hyphens (`deploy-checklist`);
   - a description that says when to use it and when not to, in the words a user would say;
   - the body: the steps, rules, and examples someone would need cold, without this session.
   Show the id, description, and an outline to the user and adjust before writing anything.

2. **Scaffold the package** in the workspace:

   ```bash
   roborepo package dev create <id> --kind=auto-skill --workspace --description="<description>"
   ```

   It prints the new `package.config.json` path; the skill file is
   `<package folder>/skills/<id>/SKILL.md`. If the id is taken, choose another with the user.

3. **Write the skill.** Replace the scaffolded `SKILL.md` body with the distilled content. Keep the
   frontmatter `name` equal to the id and the `description` from step 1.

4. **Validate:**

   ```bash
   roborepo package dev validate <id>
   ```

   Fix what it reports. If the id collides with another package or skill, remove only the folder
   you created in step 2 and start again with a new id.

5. **Ask before turning it on.** It is saved but off. With the user's yes, run
   `roborepo package enable <id>`; it applies to the user's harnesses at once.

6. **Mention backup once.** Run `roborepo package source list` and read the `local` source's
   `backup:` line.
   - Git repo with changes or unpushed commits: offer to commit the new package folder (that path
     only) and push. Do neither without a yes.
   - Synced folder or already backed up: nothing to do.
   - Only on this computer: say so in one line, and that the Local tab on the Agents page shows how
     to keep the folder in Git or a synced folder. Do not set that up unasked.

## Boundaries

- Write only inside the workspace package folder `dev create` made. Never edit built-in packages,
  or a package installed from a GitHub repo (a pinned copy that the next update replaces).
- To change a skill saved earlier, edit its `SKILL.md` in the workspace in place, then validate.
- One skill per request unless the user asks for more. Use `roborepo package dev add-skill
  <package-id> <skill-id>` to add a second skill to a package the user already has.
