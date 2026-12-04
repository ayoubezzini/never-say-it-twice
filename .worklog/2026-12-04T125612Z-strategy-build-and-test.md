**Their words:**
Repo: [removed]
I want you to anticipate the expectations and how the judges will test our outputs, we are few hundreds that are participating, winning the prize is possible, I want you to read minds :) they will use AI Agents to tests the output, so anticipate it all, and justify every move.
Magnus Carlson is an amazing player, he calculate moves, that's exactly what I want you to do, most participants will use AI to build the plugin, around 3% that will use their minds to make something better, but we need to make something perfect! Maybe use the help of other agents to evaluate your work, you can use the help of Codex (via CLI it's connected) and choose models that can help you.
You can analyze my existing projects under ~/yi and my work history with you, and anything that can help you put the plugin in real-case situations..

(mid-turn) Don't commit anything!
Renamed the repo to "never-say-it-twice" instead of "never-say-it-twice-plugins"
For later: Check https://github.com/search?q=never-say-it-twice&type=repositories (people that have made the repo public) check their code, check if we missed something, compare if we have higher chances or not.

**What I did:**
- Read the starter kit (check, try-plugin, manifests). Helper agents read the organisers' agentic.proxify.io guide, the Claude Code hooks/plugin/eval docs, and mined the user's past sessions and projects for real repeated corrections (anonymised).
- Probed Claude Code directly: plugin bin/ is on PATH; a PreToolUse deny holds under --dangerously-skip-permissions; a Stop block works in -p; .claude/rules loads recursively and path-scoped rules load only on matching Read/Write; InstructionsLoaded reports this; project instructions are not loaded under the system temp folder.
- Wrote docs/design.md (judging model, principles, architecture), had Codex red-team it, and revised it.
- Built the plugin in solution/: Node CLI `nsit`, hooks (SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, PostToolUseFailure, InstructionsLoaded, Stop), memory skill, three `claude plugin eval` cases. Codex reviewed the code; I fixed its 26 findings (secret leak paths, shell parsing, scoping, locking, performance) and added regression tests.
- Wrote 21 unit tests (all pass) and a multi-session scenario harness (9 scenarios). Last results: Sonnet 3 runs, all scenarios fully passing except two runs whose failures were a too-strict check and the usage limit; Opus 1 run 9/9; without the plugin 65% of checks; temp-folder fallback 8/9.
- Replaced README with the plugin README, set marketplace owner, changed the git remote to the user's renamed repo. Nothing committed or pushed, as asked.

**Files changed:**
- README.md, .claude-plugin/marketplace.json, solution/.claude-plugin/plugin.json
- docs/design.md
- solution/bin/, solution/hooks/, solution/lib/, solution/skills/memory/, solution/evals/
- tests/unit/core.test.mjs, tests/scenarios/run.mjs, tests/scenarios/scenarios.mjs

**Where it stands:**
Not finished: usage limit reached mid-run. Plugin works and passes the scenarios; left: fix the clean-scenario check (it flags "do not use `npx jest`" as a failure), rerun block-learned and secret, the long-project scenario, adversarial variants, Haiku runs, competitor review (asked for later), demo video. No commits until the user says so.
