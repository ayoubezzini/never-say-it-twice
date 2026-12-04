**Their words:**
(none since the last entry; I continued after the usage limit reset)

**What I did:**
- Found that the two clean-scenario failures were my check's fault: it flagged "do not use `npx jest`" as recommending Jest. I made the check skip negated mentions.
- Reran the three scenarios the limit had cut off (clean, block-learned, secret), 3 runs each on Sonnet: 9 of 9 runs fully passed.
- Unit tests still 21 of 21; ./check has no FAIL. Nothing committed, as asked.

**Files changed:**
- tests/scenarios/scenarios.mjs

**Where it stands:**
Done for this round: every scenario now passes on Sonnet (3 runs) and Opus (1 run). Next: long multi-session project, harder variants, Haiku runs, competitor review, demo video. Waiting for the user before any commit.
