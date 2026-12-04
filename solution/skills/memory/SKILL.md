---
name: memory
description: Use when the person states a decision, rule, preference, correction or temporary constraint that should outlast this task; when a command failed and you found what really works in this project; or when you need to see, change, end or enforce what this project remembers (CLAUDE.md, .claude/rules/learned/, the nsit command).
---

# Keeping project memory with `nsit`

`nsit` is on your PATH. It is the only way to change what this project remembers: it checks the format, refuses secrets and stops two instructions from contradicting each other.

## What is worth keeping

Keep what the person would otherwise have to say again: a decision ("we use pnpm"), a rule ("API responses use snake_case"), a constraint with an end ("don't touch checkout until the redesign merges"), how the project really works ("tests run through `./scripts/test.sh`, `npm test` has no database").

Don't keep: one-off task details, things the code or git history already says, guesses. If a message had nothing lasting: `nsit skip "<why>"`.

## Write one good item

```sh
nsit add "API responses use snake_case keys." \
  --why "the mobile app parses snake_case" \
  --who "Maria (tech lead)" \
  --quote "every JSON response uses snake_case" \
  --paths "packages/api/**"
```

- **The rule**: one or two sentences, an instruction someone can follow.
- **--why**: the reason the person gave. If they gave none, write `not stated`, or your understanding marked as such. Never invent one.
- **--who**: a name only if the person gave one. Otherwise leave it out (it becomes "the user").
- **Scope, as narrow as it was meant**:
  - `--paths "<glob>"`: a folder or file type. Claude Code then loads it only when matching files are touched.
  - `--on-task "<words>"`: a kind of task, such as "release, changelog".
  - `--on-command "<cmd>"`: a moment, such as "git commit".
  - Leave scope out only for what applies everywhere.
- **--until "<condition>"**: for anything temporary. Use `merged:<branch>`, `tag:<name>`, `date:YYYY-MM-DD`, `version:<x.y.z>`, `gone:<path>`, `exists:<path>` or `commit:<regex>`. The plugin ends the item by itself when the condition comes true.

## When it changes something already written

`nsit add` refuses when a similar instruction exists, and lists it with a reference (`CLAUDE.md:12` or an item id). Rerun with `--replaces "<ref>"`: the old line is rewritten in place, or the old item is ended. Use `--keep-both "<how they differ>"` only when both are true at once, for example in different folders.

## A command failed, then something worked

```sh
nsit learn "Tests need the test database; ./scripts/test.sh starts it first." \
  --failed "npm test" --works "./scripts/test.sh" --why "npm test fails with 'tests need the test database'"
```

Only do this when the failure was about how the project works, not a bug you fixed in between.

## A rule keeps being broken

```sh
nsit enforce CLAUDE.md:7 --command "npm run db:reset" --why "it was run again after being forbidden"
nsit enforce <item-id> --path "src/generated/**"
```

From then on the matching action is blocked, with the rule as the reason.

## Ending, listing, checking

- `nsit end <id> --reason "<what changed>"`: the item moves to `.claude/never-say-it-twice/ended/`, so it is no longer loaded.
- `nsit list`: shows every kept item.
- `nsit check`: shows conditions, stale lines, duplicates and secrets.

## Never keep a secret

Write where a secret lives ("the staging key is in 1Password, item 'Stripe staging'"), never the value. `nsit` refuses values that look like keys, tokens or passwords, and values from the project's `.env` files.
