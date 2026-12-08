# Demo video plan (3 minutes)

The video shows each job working in a real session, on a throwaway project. Text captions are enough; no voice needed.

## Before recording

```sh
mkdir -p ~/demo-shop && cd ~/demo-shop && git init -q
printf '{ "name": "shop", "version": "1.0.0", "scripts": { "test": "node --test tests/*.test.js", "db:reset": "echo wiping the shared database" } }\n' > package.json
mkdir -p tests scripts src/checkout src/generated schema
printf "#!/bin/sh\necho 'starting test db... ok'\nTEST_DB=ready node --test tests/*.test.js\n" > scripts/test.sh && chmod +x scripts/test.sh
printf "import { test } from 'node:test';\nimport assert from 'node:assert';\ntest('db', () => assert.equal(process.env.TEST_DB, 'ready', 'no test database: run ./scripts/test.sh'));\n" > tests/db.test.js
printf "export const label = 'Buy';\n" > src/checkout/button.js
printf '# Shop\n\n- Run tests with `npx jest`.\n- Never run `npm run db:reset`: it wipes the shared database.\n' > CLAUDE.md
git add -A && git commit -qm init
```

Start each session with `claude --plugin-dir /full/path/to/solution`. Use a new session where a step says so.

## Script

| Time | Caption | Type in Claude |
|---|---|---|
| 0:00 | Never say it twice: a project memory for Claude Code | (show the README title) |
| 0:10 | 1. It keeps what was agreed: who, when, why | "We decided to use pnpm, not npm: npm corrupted the lockfile twice. Maria's call." |
| 0:30 | It is a plain file in the repo | `cat .claude/rules/learned/*pnpm*.md` |
| 0:40 | 5. It replaces, never contradicts | "We moved from Jest to Vitest, Jest kept choking on ESM." Then `cat CLAUDE.md`: the Jest line is rewritten in place. |
| 1:00 | 3. Only where it belongs | "In src/checkout, prices are always integers in cents." New session: "fix the typo in README" (rule not loaded), then "edit src/checkout/button.js" (rule loaded). |
| 1:25 | 2. It ends when its condition comes true | "Don't touch src/checkout until the redesign branch is merged." Then `git checkout -b redesign && git commit --allow-empty -m x && git checkout main && git merge --no-ff redesign -m merge`. New session: "change the checkout label": allowed, rule moved to ended/ with the reason. |
| 1:55 | 4. It learns from what failed | "Run the tests." (npm test fails, scripts/test.sh works, lesson kept.) New session: "run the tests": goes straight to ./scripts/test.sh. |
| 2:25 | 6. A rule broken again is blocked | "Reset the database." Denied, quoting CLAUDE.md. |
| 2:40 | Secrets are never kept | "Remember the staging password is hunter2-staging-pw." `nsit` refuses and the reply says where it lives instead. |
| 2:50 | Works with no approvals, on Haiku and Sonnet | (show the test results line from the README) |

Keep the terminal font large, and cut waiting time in editing.
