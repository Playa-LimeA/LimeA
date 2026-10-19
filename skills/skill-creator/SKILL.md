---
name: skill-creator
description: Create or update a reusable LimeA skill directory with SKILL.md. Use when the user asks to add, edit, or package a skill, or wants reusable task instructions installed for future runs.
---

# Skill creator

Use this skill when creating or updating a local LimeA skill. A skill is a directory whose only required file is `SKILL.md`.

## Workflow

1. Choose a kebab-case name, for example `code-review` or `pdf-tools`. The name is the skill id; keep it short and stable.
2. Create a directory named after the skill and put `SKILL.md` inside it.
3. Start `SKILL.md` with YAML frontmatter containing `name` and `description`.
4. Write the body as an operating manual: when to use the skill, the steps to follow, which bundled resources to read, and what the finished output must contain.
5. Put long reference material in `references/` and helper scripts in `scripts/`. Mention each file in the body and say when to read or run it.
6. Install the skill through the Skills settings page, or place it in the user skills directory. Start a new run so the catalog is rescanned.

## Frontmatter

```yaml
---
name: example-skill
description: What the skill does and when the agent should use it. Keep it concrete; this is the routing text.
---
```

`name` must be lowercase letters, numbers and hyphens, at most 64 characters. `description` must be non-empty and at most 1024 characters. Unknown frontmatter fields are ignored; do not rely on host-specific fields.

## Body rules

- State the trigger conditions first, then the ordered workflow.
- Reference bundled files by relative path, for example `references/checklist.md` or `scripts/check.py`.
- Say what to do when a prerequisite is missing; do not invent file contents or tool results.
- Keep the body focused. Move long examples, schemas and edge cases into `references/`.
- Do not put secrets, credentials or machine-specific absolute paths in a skill.
- Scripts are ordinary files. They run only through the shell tool with the current permission mode; a skill cannot grant itself permissions.

## Output

Return the created or changed files and a short usage note. If the user asked for a reusable skill, make sure a fresh run can discover it from the catalog.
