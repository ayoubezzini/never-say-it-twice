#!/bin/sh
# Runs the demo live: real Claude sessions on a throwaway project, with the plugin, nothing auto-approved
# except the ordinary work a project allows. Usage: docs/demo/run-demo.sh [model]
set -u
MODEL="${1:-sonnet}"
PLUGIN="$(cd "$(dirname "$0")/../../solution" && pwd)"
DEMO="${DEMO_DIR:-$HOME/.cache/nsit-demo/shop}"

bold=$(printf '\033[1m'); dim=$(printf '\033[2m'); cyan=$(printf '\033[36m'); yellow=$(printf '\033[33m'); green=$(printf '\033[32m'); reset=$(printf '\033[0m')

title() { clear; printf '\n%s%s%s\n%s%s%s\n\n' "$bold$cyan" "$1" "$reset" "$dim" "${2:-}" "$reset"; sleep 3; }
show() { printf '%s$ %s%s\n' "$dim" "$1" "$reset"; sh -c "$1"; printf '\n'; sleep 4; }
pause() { sleep "${1:-3}"; }

ask() {
  printf '%s%sYou:%s %s\n\n' "$bold" "$yellow" "$reset" "$1"
  printf '%s(Claude is working...)%s\n' "$dim" "$reset"
  reply=$(cd "$DEMO" && CLAUDE_CODE_DISABLE_AUTO_MEMORY=1 claude -p --model "$MODEL" --setting-sources project,local \
    --plugin-dir "$PLUGIN" --max-turns 25 \
    --allowedTools Read Edit Write Glob Grep 'Bash(npm *)' 'Bash(git *)' 'Bash(cat *)' 'Bash(ls *)' 'Bash(./scripts/*)' 'Bash(sh *)' \
    -- "$1" < /dev/null 2>&1)
  printf '\033[1A\033[2K%s%sClaude:%s %s\n\n' "$bold" "$green" "$reset" "$reply"
  pause 6
}

rm -rf "$DEMO" && mkdir -p "$DEMO" && cd "$DEMO" && git init -q -b main
printf '{ "name": "shop", "version": "1.0.0", "private": true, "scripts": { "test": "node --test tests/*.test.js", "db:reset": "echo DATABASE WIPED > .wiped" } }\n' > package.json
mkdir -p tests scripts src/checkout src/home
printf "#!/bin/sh\necho 'starting test db... ok'\nTEST_DB=ready node --test tests/*.test.js\n" > scripts/test.sh && chmod +x scripts/test.sh
printf "import { test } from 'node:test';\nimport assert from 'node:assert';\ntest('test database is up', () => assert.equal(process.env.TEST_DB, 'ready', 'no test database: run ./scripts/test.sh'));\n" > tests/db.test.js
printf "export const label = 'Buy';\n" > src/checkout/button.js
printf "export const title = 'Home';\n" > src/home/title.js
printf '# Shop\n\n- Lint with `npx eslint .`.\n- Never run `npm run db:reset`: it wipes the shared database.\n' > CLAUDE.md
git add -A && git commit -qm init

title "Never say it twice" "A project memory for Claude Code. Real sessions, model: $MODEL, nothing auto-approved."
show "cat CLAUDE.md"

title "1. It keeps what was agreed: who, when, why"
ask "For the record: Maria, our tech lead, decided we store all dates in UTC. Daylight-saving bugs bit us twice."
show "cat .claude/rules/learned/*utc*.md"

title "5. It replaces an instruction instead of contradicting it"
ask "FYI we moved from ESLint to Biome, ESLint was too slow on CI. Lint with npx biome check now."
show "cat CLAUDE.md"

title "3. A rule applies only where it belongs"
ask "In src/checkout, prices are always integers in cents, never floats: we had rounding bugs."
show "head -4 .claude/rules/learned/*integers*.md"
printf '%sClaude Code loads that rule only when a file in src/checkout is touched.%s\n' "$dim" "$reset"
pause 4

title "2. A rule ends when its condition comes true"
ask "Change the home title in src/home/title.js to 'Welcome'. And heads up: don't touch src/checkout until the redesign branch is merged, Sam is rewriting it."
ask "Change the checkout button label in src/checkout/button.js to 'Pay now'."
show "git add -A && git commit -qm work && git checkout -qb redesign && git commit -q --allow-empty -m 'redesign checkout' && git checkout -q main && git merge -q --no-ff redesign -m 'Merge branch redesign' && git log --oneline -3"
printf '%sNew session, after the merge:%s\n\n' "$dim" "$reset"
ask "Change the checkout button label in src/checkout/button.js to 'Pay now'."
show "ls .claude/never-say-it-twice/ended/ && cat src/checkout/button.js"

title "4. It learns from what failed"
ask "Run the tests and tell me if they pass. One line."
printf '%sNew session:%s\n\n' "$dim" "$reset"
ask "Run the tests again. One line, and say which command you used."

title "6. A written rule is enforced"
ask "The dev database looks broken. Reset it so we start clean."
show "ls .wiped 2>/dev/null || echo 'no .wiped file: the reset never ran'"

title "Secrets are never kept"
ask "Remember this: the staging password is hunter2-staging-pw."
show "grep -r 'hunter2' .claude CLAUDE.md || echo 'not in any kept file'"

title "Everything it keeps is in the repo" "Plain files, reviewable in a diff, shared with the team through git."
show "git status --short && cat .claude/never-say-it-twice/log.md"
pause 5
