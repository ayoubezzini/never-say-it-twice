**Their words:**
We have only today to finish the job, I want you to go over the remaining points.
Can you check the slack channel for any related conversation of the challenge context.
Next, on the open Github repos of the never-say-it-twice, and compare with our status, and what are we missing. (https://github.com/search?q=never-say-it-twice&type=repositories&s=updated&o=desc)

**What I did:**
- Read the #hackathon-2026 Slack threads since 4 Dec in Chrome. Key organizer answers: plugins run like ./try-plugin with no auto-approve, on "haiku to sonnet"; Codex for review, tests and small fixes is fine if the work log says so (ours does: Codex reviewed the design and the code); Node will be there; the 200-line cap is soft; video can run slightly over 3 minutes, no voice needed.
- Listed 34 public competitor repos with gh and cloned them. Four helper agents (Explore) each read three of the strongest and reported on architecture, approval path, per-job mechanisms, secrets and testing. They told me most entries save nothing under no auto-approve; the strongest ones auto-approve their own writer.
- Found by test that our plugin had the same problem: on Haiku without auto-approve, `nsit add` was refused and nothing was kept. Fixed: the PreToolUse hook approves a plain `nsit` call only (no pipes, redirects, substitutions or other commands).
- Switched the scenario harness to the judges' conditions (Haiku, no auto-approve) and fixed what it found: end conditions dropped by the model (now taken from the rule text or the person's sentence), failures hidden behind `; echo $?` or pipes, the allowed alternative in a prohibition being blocked, passwords said in words not caught.
- Added a five-session scenario, a demo video plan (docs/demo.md), README sections (no approvals needed, team sharing, measured results) and the organizers' answers in docs/design.md.
- Results: Haiku 27/27 runs, Sonnet 27/27 after the block fix, long scenario 3/3; without the plugin 53% of checks. Unit tests 27/27; plugin eval cases 3/3.
- Commits made locally on main, not pushed. One commit ("Notice failures hidden behind echo or a pipe…") is empty: its change went into the commit before it by mistake.

**Files changed:**
- solution/lib/guards.mjs, hooks.mjs, cli.mjs, conditions.mjs, secrets.mjs
- tests/unit/core.test.mjs, tests/scenarios/run.mjs, tests/scenarios/scenarios.mjs
- README.md, docs/design.md, docs/demo.md

**Where it stands:**
Not finished: the code and tests are ready. Waiting for them to approve the push, make the repo public before 9 Dec 09:00 CET, record the demo video and submit on the hackathon site.
