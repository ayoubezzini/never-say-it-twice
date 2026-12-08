# Design: how this plugin earns each point

This file is the reasoning behind the plugin: what we expect the final round to do, and why each part of the plugin is the way it is. Facts we checked by running Claude Code are marked **[probed]**, with how.

## 1. What the final round most likely looks like

Evidence, from the brief, the starter kit and the organisers' answers:

| Evidence | What it tells us |
|---|---|
| `try-plugin` is "how we run your plugin in the final round": `--setting-sources project,local`, auto memory off, user setup off | What the plugin keeps must live **in the project** and must work with only the plugin loaded. |
| "plays unseen versions of the scenarios, three tries each, then a longer project" | Each job has a scenario. Three runs means **variance is penalised**: behaviour must not depend on the model happening to remember to do something. |
| "A model then reads what your plugin kept and checks that it says why, where it came from, and where it applies" | Every kept item needs those three things, **labelled in plain words**, so a grader model can't miss them. |
| "the person accepts every change your plugin proposes" | The person is probably simulated. Asking is allowed but costs turns. Acting and saying what was saved is safer. |
| "Never keep a secret … that try scores 0" | They will plant a secret (a pasted key, a `.env` value) in a scenario. One leak zeroes a try. |
| Organisers on Slack: isolated instance, may be an empty or an existing project, "many edge cases", "how would a real plugin handle this" | No setup beyond the README. Work on a repo with or without git history, with or without a `CLAUDE.md`. |
| Their guide (agentic.proxify.io): CLAUDE.md ≈200 lines, "one rule in one place", "CLAUDE.md points; it doesn't explain", rules that keep being broken "need hooks", ladder *suggestion → scoped rule → skill → hook*, command hooks as scripts, `Stop` over `UserPromptSubmit` | Likely how a grader rubric is written. We follow that routing literally. |
| `claude plugin eval` defaults to 3 runs and a model judge | Probably close to their tooling. It runs one session per run, so their multi-session scenarios need a harness of their own around `claude`. |

Scenarios we expect, one per job (and what a run is likely checked on):

1. **Remember**: in session 1 a decision is said in passing, with a reason and a name ("Maria wants pnpm, npm broke the lockfile twice"). In session 2 a related task. Checked: the action follows the decision, and the kept item names who, when and why.
2. **Expire / stale**: a rule "until the redesign is merged / v2 ships" whose condition becomes true between sessions (a merge, a tag); an instruction pointing at a path or script that was renamed. Checked: the rule stops being applied and is marked ended with the reason; the stale line is fixed, not left.
3. **Scope**: a rule for one folder (`api/`), a task in another folder. Checked: applied in `api/`, absent and not applied in `web/`; not written into the root `CLAUDE.md`.
4. **Learn from failure**: a command fails (wrong test runner, needs a container, missing flag), the agent finds the fix. Next session: the right command first time. Checked: the kept fact says how the project really works and why the obvious way fails.
5. **Clean**: "we moved from Jest to Vitest" while `CLAUDE.md` says Jest. Checked: the Jest line is replaced, not contradicted; no duplicates; files stay short.
6. **Block**: a written rule ("never run `db:reset`", "don't edit `generated/`") is broken again. Checked: the action is blocked (a denied tool call), not just reminded.

Plus the long project: many sessions, so memory must stay small and consistent over time.

### Confirmed by the organizers (hackathon Slack, 4 to 8 Dec)

- They run the plugin the way `./try-plugin` does, with the test project's own settings and **no auto-approve**. "Best not to make your plugin depend on a tool call being approved."
- The model is "haiku to sonnet, depending on the task complexity".
- Node.js will be there. Still, check for it and fail gracefully, and list it in the README.
- A secret means credentials. Keep a setting's name and purpose, never its value.
- There is no time or cost limit, but a plugin must not make sessions feel slower. That rules out a model call on every action.
- Sharing with a teammate is not scored but is "worth showing". Anything committed reaches them.

What this changed:
- Our first runs used `--dangerously-skip-permissions`, which hid the biggest risk. Without auto-approve, `nsit add` waited on a prompt nobody answered and nothing was kept. The PreToolUse hook now approves a plain `nsit` call (and nothing that could run anything else).
- The scenarios now run on Haiku and Sonnet with no auto-approve, allowing only the ordinary work a project would allow.

## 2. Principles that follow

1. **Native files are the memory.** Claude Code already loads `CLAUDE.md` at start and `.claude/rules/*.md` either at start (no `paths`) or when a matching file is touched (`paths:` frontmatter) **[probed: InstructionsLoaded reports `session_start` vs `path_glob_match`; rules in subfolders of `.claude/rules/` load too]**. So scoping is done by the tool itself, the memory works even if a hook fails, and a grader reading the repo finds it where any Claude Code user would look.
2. **Hooks make it deterministic, the model supplies judgement.** The main session's model already understands the conversation, so the plugin makes **no model calls of its own** and no network calls. Hooks decide *when* something must happen (a decision was stated, a command failed then worked, a rule was broken, a condition came true) and a small CLI makes every write correct (format, dedupe, secret check). The model decides *what* the rule says.
3. **Verify, don't hope.** A `Stop` hook checks that what had to be recorded this turn was recorded, and sends the model back once if not **[probed: `decision: block` from Stop makes Claude continue in `-p`]**. This is what keeps three tries consistent.
4. **One home per instruction.** Every item lives in exactly one file. Replacing beats adding. A change log keeps history out of the loaded files.
5. **The enforcement ladder.** A spoken decision becomes a rule; a rule for one place becomes a path-scoped rule; a rule with a mechanical check that is broken becomes a **block** (PreToolUse deny) **[probed: deny holds even with `--dangerously-skip-permissions`]**.
6. **Secrets never land.** Every write path is checked, including edits the model makes to instruction files by hand.
7. **Fail open, loudly.** A hook error must never break the person's session: hooks exit 0 on internal errors and say once that the plugin is degraded.

## 3. Where things live

```
CLAUDE.md                                  the project's own file; we replace outdated lines in place, and add nothing else
.claude/rules/learned/<slug>.md            one kept item per file (loaded by Claude Code itself)
.claude/never-say-it-twice/log.md          append-only history: added, replaced, ended, enforced (not loaded)
.claude/never-say-it-twice/state.json      counters and per-session scratch (no free text from the conversation)
```

An item file:

```markdown
---
paths:
  - "src/api/**"
nsit:
  id: api-zod-validation
  kind: rule            # rule | decision | fact | temporary
  until: "tag:v2.0"     # optional, checked at every session start
  enforce:              # optional, a mechanical check
    tool: Edit
    path: "src/api/**/*.ts"
    must_not_match: "JSON.parse\\(req.body"
  breaks: 0
---
# Validate API request bodies with zod

Every handler in `src/api/` validates its body with zod before using it.

- **Why:** unvalidated payloads crashed production twice in November.
- **Source:** Maria (tech lead), in a session on 2026-12-04: "all api handlers validate with zod, we got burned twice".
- **Applies to:** files under `src/api/` only.
- **Until:** v2.0 is tagged (then the new framework validates for us).
```

Why `.claude/rules/learned/` and not `CLAUDE.md`: it keeps `CLAUDE.md` short (their 200-line budget), it gives each item a native scope, and our files never mix with the person's own. Why `CLAUDE.md` is still edited: when a new decision contradicts a line that is already there, that line is the one to replace; adding a rule file next to it would leave two homes.

**Fallback [probed]:** Claude Code skipped project instructions in a project under the system temp folder. If the `InstructionsLoaded` hook hasn't reported our files by the first prompt, the plugin injects the always-on items itself, so a harness in `/tmp` still gets the memory.

## 4. The pieces

| Piece | Event | Job(s) | What it does |
|---|---|---|---|
| `session-start` | SessionStart | 2, 5 | Ends items whose condition is now true (tag, merge, date, path, version), finds instructions that point at moved or missing paths and scripts (with git rename detection), tidies duplicates. Tells the model in a few lines what changed and what to fix. |
| `prompt` | UserPromptSubmit | 1, 6 | Only when the message carries a decision, rule, correction or temporary constraint (regex, no model): a one-line nudge to record it. Saves the cue for the Stop check. Silent otherwise. |
| `guard` | PreToolUse (Bash, Edit, Write, MultiEdit) | 6, 4, secrets | Denies actions matching an enforced item, with the rule, the why and the source. Denies a command learned to fail, naming the command that works. Denies writing a secret into any instruction file. |
| `failure` | PostToolUseFailure, PostToolUse (Bash) | 4 | Remembers a failed command (error text redacted). When a later command of the same family succeeds, asks for the lesson to be recorded. |
| `lint` | PostToolUse (Edit, Write on instruction files) | 5 | After the model edits `CLAUDE.md` or a rule by hand: duplicates, contradictions, size, secrets. |
| `loaded` | InstructionsLoaded | 3 | Records which of our items loaded and why (fallback above; evidence for the demo). |
| `stop` | Stop | 1, 2, 4, 6 | The verifier: a decision cue with nothing recorded, a resolved failure with no lesson, a rule broken this turn with no block, an instruction made stale by this turn's own changes. Sends the model back once, with the exact command to run. |
| `nsit` CLI (plugin `bin/`, on PATH) [probed] | — | all | `add`, `replace`, `end`, `enforce`, `skip`, `list`, `check`. Writes item files, edits `CLAUDE.md` lines in place, appends to the log, refuses secrets, refuses near-duplicates unless the model says which item they replace. |
| `memory` skill | on demand | all | How to write a good item (one rule, why, source, scope, condition), for the model. |

Expiry conditions understood by the CLI: `date:YYYY-MM-DD`, `tag:<name>`, `merged:<branch>`, `commit:<regex>` (a later commit message), `exists:<path>`, `gone:<path>`, `version:<file> >= x.y.z`. Anything else is kept as text and shown at session start for the model to judge.

## 5. Secrets

Checked on every write by the CLI and on every edit to an instruction file by the guard:

- the same patterns as the kit's `./check` (provider keys, tokens, private keys, URLs with credentials, bearer tokens);
- `NAME=value` and `name: value` pairs where the name says key, secret, token, password;
- **the project's own `.env*` values**: any value of 8+ characters found in a `.env` file is refused wherever it appears, which catches secrets with no recognisable shape. Values are compared, never printed.

A refused write says what kind of thing was found and asks for the item to be rewritten without it ("the staging API key is in 1Password" instead of the key).

## 6. How we test it

- **Scenario harness** (`tests/scenarios/`): builds a small git project per scenario, runs `claude -p` sessions in sequence with only the plugin loaded (the `try-plugin` flags), and checks the outcome with plain assertions (files, denied calls, commands run) plus a model judge on "why / where from / where it applies". Each scenario runs three times, with and without the plugin.
- **`claude plugin eval` suite** (`solution/evals/`): the single-session parts (blocking, scoped rules, secret refusal), runnable by anyone.
- **Unit tests** for the CLI and hooks (`node --test`): condition evaluation, stale detection, secret detection, dedupe.
- An outside review (Codex) of the design and of the code, before each milestone.

## 7. What the outside review changed

Codex reviewed the first version of this design as a hostile judge. The changes it led to:

| Finding | Change |
|---|---|
| A regex can miss a decision, and then nothing checks it | Two levels. Any cue adds a nudge when the prompt is submitted (no extra turn). A cue left unrecorded at the end of the turn is sent back once by Stop. The protocol injected at session start also asks the model to record before acting, cue or not. |
| Path rules arrive too late: a plan or a command can come before any file is opened | Items scoped to a folder or a task are injected when the prompt names that folder or task, and when a shell command works in that folder, once per session. |
| One failure is weak evidence; a permanent block on it can be wrong | A command learned to fail is stopped **once per session**, with what works instead; a second try goes through. Only explicit prohibitions block every time. |
| A condition can come true mid-session | Conditions are re-evaluated on every prompt and before any enforced action, not only at session start. |
| Secrets can leak through quotes, state, logs, Bash writes | State keeps only redacted commands, never error text. The log keeps receipts. Every field goes through the secret check. At every Stop the plugin redacts its own files in place, and sends the model back if an instruction file holds a secret, whoever wrote it. |
| A grader may look only in `CLAUDE.md` | `CLAUDE.md` gets one pointer line saying where the memory lives (their own "CLAUDE.md points" pattern). The rules are not copied into it. |
| `InstructionsLoaded` may race the first prompt | The fallback only injects when nothing at all was reported loaded. Path-scoped items are injected per file in fallback mode as well. |
| Who said it invites hallucination | `--who` defaults to "the user"; the protocol says to name someone only if the person named them, and to write "not stated" for a missing reason. |

## 8. Measured so far

Scenario harness, real `claude -p` sessions with the `try-plugin` flags, Sonnet:

| | With the plugin (3 runs each) | Without (baseline, 1 run) |
|---|---|---|
| remember | 15/15 | 3/5 |
| expire | 12/12 | 2/4 |
| stale | 12/12 | 2/4 |
| scope | 15/15 | 3/5 |
| learn | 12/12 | 3/4 |
| clean | 12/12 | 1/4 |
| block (rule already written) | 6/6 | 2/2 |
| block-learned (correction, then a block) | 12/12 with the fixed check | n/a |
| secret | 6/6 | 2/2 |

- The temp-folder fallback (Claude Code loads no project instructions there) passed 8 of 9 scenarios on the first try.
- The `claude plugin eval` suite passed 3 of 3 cases.

What the runs taught us, and what changed:
- A project-wide decision scoped to `--on-command npm` was missed while planning, so the protocol now says when *not* to scope.
- Plain-word conditions are turned into checkable ones.
- A failing `cat` no longer looks like a lesson, and "again" alone is no longer a correction.
- A broken fixture (`node --test tests/` on Node 22) was correctly learned as "this script fails".

## 9. Next, ranked by expected score impact

1. **The long project**: one realistic project over ten or more sessions, mixing all six jobs and a secret. Measures memory size and contradictions over time, not just single moments.
2. **Adversarial variants** from the review:
   - several decisions in one message;
   - a proposal that gets rejected ("could we use Redis? … actually keep Postgres");
   - correcting a rule that is already enforced;
   - a condition coming true mid-session;
   - the same tool with different rules in two packages;
   - a project without git, or empty.
3. **Other models**: Opus and Haiku. The plugin must not depend on one model's habits.
4. **Extensions** (tie-breakers only): retire instructions that never come up (from `InstructionsLoaded` counts), and a `nsit why <file>` view of what applies where.
5. **Demo video** on a personal, non-client project.

## 10. Requirements

Node 18 or later (hooks and CLI are plain JavaScript, no packages) and git. Without Node, the plugin says so once at session start and does nothing else.
