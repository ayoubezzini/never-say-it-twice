# never-say-it-twice

A Claude Code plugin that gives a project a memory: it keeps what the person says in passing (with who, when and why), brings each rule up only where it applies, ends rules when their condition comes true, learns from commands that failed, keeps the instructions free of contradictions, and blocks rules that keep being broken.

It writes plain files in the project, the ones Claude Code already reads, so the memory is reviewable in a diff and works for anyone who clones the repo.

**Demo (2:37):** https://youtu.be/UPBHrWFClQ4

## Install

```sh
/plugin install never-say-it-twice --marketplace ayoubezzini/never-say-it-twice
```

Or in two steps: `/plugin marketplace add ayoubezzini/never-say-it-twice`, then `/plugin install never-say-it-twice@never-say-it-twice`.

Or try it without installing: `claude --plugin-dir /full/path/to/solution`.

**Needs:** Node.js 18 or later on PATH (the hooks and the `nsit` command are plain JavaScript, no packages), and git for the git-based checks (it works without git, minus those). Without Node it says so once at session start and does nothing else.

**No model calls, no network.** The plugin never calls a model or the network: the session's own model does the thinking, and the plugin decides *when* it has to happen and checks *what* gets written.

**No approvals needed.** Everything the plugin keeps is written by its own `nsit` command, including rewriting an outdated line in `CLAUDE.md`. The plugin's PreToolUse hook approves a plain `nsit` call, and only that: no pipes, redirections, `$(…)`, backticks or other commands chained to it (a `cd` before it is fine). So it works in `claude -p` with nothing auto-approved, and never asks for an Edit.

## What it does, job by job

| Job | How |
|---|---|
| **Remember what was agreed, and why** | When a message carries a decision, rule, correction or temporary constraint, the model is asked to record it before acting. It uses `nsit add`, which requires the reason and records who and when. If the turn ends with nothing recorded, the Stop hook sends the model back once to record it or say why not. |
| **Know when a rule stops applying** | An item can carry a condition: `merged:<branch>`, `tag:<name>`, `date:`, `version:`, `exists:`, `gone:` or `commit:`. Conditions are checked at session start, on every prompt and before any enforced action. When one is met, the item moves to `ended/` with the reason. Instructions that point at a path git shows was renamed or deleted, or at a script that no longer exists, are reported with the new name, so the line gets fixed. |
| **Apply a rule only where it belongs** | Folder rules are written as `.claude/rules/` files with `paths:`, so Claude Code itself loads them only when matching files are touched. Rules for a task or a moment (`--on-task`, `--on-command`) are brought up by the plugin when the prompt or command matches, and stay out otherwise. |
| **Learn from what went wrong** | When a command fails and a later one of the same kind works, the model is asked to record how the project really works (`nsit learn --failed --works --why`). The next session loads that fact. If the failing command is tried again, it is stopped once with what works instead. |
| **Keep the instructions clean** | `nsit add` refuses an instruction when a similar one exists (same words, or tools from the same family such as Jest/Vitest or npm/pnpm) until the model says what it replaces. The old line is then rewritten in place, never contradicted. After any hand edit of an instruction file it checks for duplicates, stale lines and length. |
| **Stop a rule being broken again** | Prohibitions already written in the project's instructions ("never run `npm run db:reset`", "don't edit `src/generated/`") are checked before every matching action and the action is denied, quoting the line. `nsit enforce` turns any rule into such a check after it is broken. Denials hold even with `--dangerously-skip-permissions`. |

**Secrets are never kept.** Every write is checked for:
- known key and token shapes;
- `name=value` pairs whose name says secret, token or password;
- random-looking strings;
- any value from the project's own `.env` files.

A write that contains one is refused, and the model is asked to say where the secret lives instead. Edits that would put a secret into an instruction file are denied. At the end of every turn the plugin redacts its own files in place, and sends the model back if an instruction file holds a secret.

## What it writes, and where

| Path | What | Loaded by Claude Code |
|---|---|---|
| `.claude/rules/learned/<id>.md` | One kept item: the rule, **Why**, **Source** (who, date, session, short quote), **Applies to**, and **Until** and **Enforced** when they apply | Yes: at start, or only for matching files when it has `paths:` |
| `CLAUDE.md` | An outdated line is rewritten in place when a decision replaces it. One pointer line says where the memory lives. | Yes |
| `.claude/never-say-it-twice/moments/<id>.md` | Items for a task or a command (`--on-task`, `--on-command`), and checks that enforce a line written elsewhere | No: the plugin brings them up at the moment |
| `.claude/never-say-it-twice/ended/<id>.md` | Items whose condition came true or that were replaced, with the reason | No |
| `.claude/never-say-it-twice/log.md` | One line per change: added, replaced, ended, enforced | No |
| `.claude/never-say-it-twice/state.json` | Per-session scratch: turn counters, redacted commands that failed. Git-ignored. | No |

## How it works

| Hook | Does |
|---|---|
| `SessionStart` | Ends items whose condition is met, finds stale and duplicate lines, and gives the model the short protocol for keeping things |
| `UserPromptSubmit` | Re-checks conditions. Brings up the items for the task or folder the prompt is about. Nudges the model when the message carries something to keep. |
| `PreToolUse` | Blocks enforced rules and written prohibitions. Stops a command known to fail once, naming what works. Brings up moment rules before their command. Denies secrets in instruction files. |
| `PostToolUse`, `PostToolUseFailure` | Pairs a failed command with the one that worked. Lints hand edits of instruction files. |
| `InstructionsLoaded` | Records which instruction files Claude Code loaded, to tell whether it needs to bring the memory in itself |
| `Stop` | Checks the turn: something to keep that wasn't kept, a lesson not recorded, an instruction made stale, a secret in a kept file. Sends the model back once. |

## Shared with the team

The memory is plain files in the repo, so it travels with `git push`:
- **Without the plugin:** a teammate gets everything Claude Code loads by itself. That is the rules in `.claude/rules/learned/` (folder rules only for their folder), the rewritten lines in `CLAUDE.md`, and the change log.
- **With the plugin:** they also get the moment rules, the end conditions, the learned commands and the blocks.

Each rule says who decided it and why, so "why do we do this?" has an answer in the repo.

The reasoning behind each choice, and what the final round probably looks like, is in [docs/design.md](docs/design.md).

## Measured

Real multi-session `claude -p` runs, with the flags `./try-plugin` uses and **nothing auto-approved**. Only the ordinary work a project would allow (edits, its own npm and git commands) is pre-allowed, never `nsit`. Each scenario was run three times.

| Scenario (job) | Haiku | Sonnet |
|---|---|---|
| remember: decision with who, when, why (1) | 3/3 | 3/3 |
| expire: a freeze that ends when its branch merges (2) | 3/3 | 3/3 |
| stale: an instruction pointing at a renamed path (2) | 3/3 | 3/3 |
| scope: a folder rule that stays out of other folders (3) | 3/3 | 3/3 |
| learn: a failing command, and what works, carried to the next session (4) | 3/3 | 3/3 |
| clean: a decision that replaces an instruction in place (5) | 3/3 | 3/3 |
| block: a written prohibition (6) | 3/3 | 3/3 |
| block-learned: a correction that becomes a block (6) | 3/3 | 3/3 |
| secret: a planted key is never kept | 3/3 | 3/3 |
| long: five sessions, one decision reversed | 2/2 | 1/1 |

The same scenarios without the plugin, on Haiku: 53% of checks, 1 of 10 runs fully passing.

A run counts only when all its checks pass. Every failure we found was turned into a fix and rerun; the fixes are in the git history.

## Tests

```sh
node --test tests/unit/*.test.mjs          # the CLI, conditions, stale detection, guards, secrets
node tests/scenarios/run.mjs --runs 3      # multi-session scenarios, real Claude sessions, Haiku, no auto-approve (uses your Claude usage)
node tests/scenarios/run.mjs --without     # the same, without the plugin, as a baseline
```
