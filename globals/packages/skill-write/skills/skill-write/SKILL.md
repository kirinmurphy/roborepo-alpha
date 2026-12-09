---
name: skill-write
description: >
  Save what the user and agent worked out in this session as the user's own skill, in their
  RoboRepo workspace (listed on the Agents page's Local tab). Use on /skill-write or when the user asks
  to "save this as a skill", "make this a skill", or "turn this into a skill". Do not use for
  editing built-in or shared RoboRepo skills (roborepo-support covers those), installing skills
  from GitHub, or skills for one repo only.
---

# Skill Write

Turn something the user and agent worked out in this session into a skill the user owns. The skill
is saved as a package in the user's workspace: the folder whose card the Agents page's Local tab
shows, titled by its path. Workspace packages are used in place: the saved files are the version in
use, and later edits take effect without installing or updating anything.

## Steps

1. **Distill the skill.** From the session, write down:
   - an id: lowercase letters, digits, and hyphens (`deploy-checklist`);
   - a description that says when to use it and when not to, in the words a user would say;
   - the body: the steps, rules, and examples someone would need cold, without this session.
   Show the id, description, and an outline to the user and adjust before writing anything.
   Before showing the id, run `roborepo skill inspect <id>`. Anything but `skill not found` means a
   skill by that name already exists (a harness's own skill keeps loading instead of a new one), so
   pick another id.

2. **Make sure the user chose where their skills live.** Run `roborepo workspace status` and read
   its `location:` line.
   - `chosen` or `env`: go on.
   - `default`: no folder was chosen yet, so the workspace is only on this computer. Ask once:
     keep it here, or move it to a folder that backs it up (a synced folder such as Dropbox or
     iCloud Drive, or a Git repo they push, or a folder of skills they already have)? To keep it, run
     `roborepo workspace use <the workspaceRoot path status printed>`. To move it, run
     `roborepo workspace move <folder>` with the folder they name; it copies the workspace there
     (into a `roborepo-workspace` folder when theirs holds other things), points RoboRepo at it,
     and re-applies it. Do neither without their answer.

3. **Scaffold the package** in the workspace:

   ```bash
   roborepo package dev create <id> --kind=auto-skill --workspace --description="<description>"
   ```

   It prints the new `package.config.json` path; the skill file is
   `<package folder>/skills/<id>/SKILL.md`. If the id is taken, or a harness already has its own
   skill by that name, it refuses and writes nothing: choose another id with the user.

4. **Write the skill.** Replace the scaffolded `SKILL.md` body with the distilled content. Keep the
   frontmatter `name` equal to the id and the `description` from step 1.

5. **Validate:**

   ```bash
   roborepo package dev validate <id>
   ```

   Fix what it reports. If the id collides with another package or skill, remove only the folder
   you created in step 3 and start again with a new id.

6. **Turn it on,** so the user can try it right away:

   ```bash
   roborepo package enable <id>
   ```

   It applies to the user's harnesses at once. Tell the user it is on, and that its switch on the
   Agents page's Local tab (or `roborepo package disable <id>`) turns it off. Skip this only when
   the user asked to keep it off.

7. **Mention backup once.** Run `roborepo package source list` and read the `local` source's
   `backup:` line.
   - Git repo with changes or unpushed commits: offer to commit the new package folder (that path
     only) and push. Do neither without a yes.
   - Git repo with no remote: say in one line that nothing is pushed anywhere yet.
   - Backed up: nothing to do.
   - Git couldn't read the folder's state: say so in one line, and don't offer to commit.
   - Not in a Git repo: RoboRepo can't tell whether a sync service keeps the folder. If the user
     hasn't said, mention once that a synced folder or a pushed Git repo backs it up, and that the
     workspace card's menu on the Local tab has **Move to Another Folder**. Do not move it unasked.

## Boundaries

- Write only inside the workspace package folder `dev create` made. Never edit built-in packages,
  or a package installed from a GitHub repo (a pinned copy that the next update replaces).
- To change a skill saved earlier, edit its `SKILL.md` in the workspace in place, then validate.
- One skill per request unless the user asks for more. Use `roborepo package dev add-skill
  <package-id> <skill-id>` to add a second skill to a package the user already has.
- A skill for one repo only is not saved here: say that RoboRepo does not create repo skills yet,
  and that the repo's own skills folder (`.claude/skills/`, `.agents/skills/`) is where one goes.
