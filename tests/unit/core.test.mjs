import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { main } from '../../solution/lib/cli.mjs';
import { evaluate } from '../../solution/lib/conditions.mjs';
import { cues } from '../../solution/lib/cues.mjs';
import { check, prohibitions } from '../../solution/lib/guards.mjs';
import { matches } from '../../solution/lib/glob.mjs';
import { findSecrets } from '../../solution/lib/secrets.mjs';
import { similarity } from '../../solution/lib/similar.mjs';
import { findStale } from '../../solution/lib/stale.mjs';
import { Store } from '../../solution/lib/store.mjs';

// Fake secrets are assembled at runtime so this file never matches a secret scanner itself.
const fakeKey = ['sk', 'ant', 'api03', 'Zx9Qw8Er7Ty6Ui5Op4As3Df2Gh1Jk0Lz'].join('-');
const fakeGithub = `ghp${'_'}${'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'}`;

function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'nsit-'));
  const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'Test');
  writeFileSync(join(dir, 'README.md'), 'x\n');
  git('add', '-A');
  git('commit', '-qm', 'init');
  return { dir, git };
}

function nsit(dir, ...argv) {
  let out = '';
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = (chunk) => { out += chunk; return true; };
  try {
    const code = main(argv, dir);
    return { code, out };
  } finally {
    process.stdout.write = write;
  }
}

test('secrets: known shapes, .env values and random tokens are found; ordinary text is not', () => {
  const { dir } = repo();
  writeFileSync(join(dir, '.env'), 'APP_NAME=demo\nSTAGING_DB_PASSWORD=hunter2-but-longer\n');
  assert.ok(findSecrets(`use ${fakeKey} for staging`).length);
  assert.ok(findSecrets(`token ${fakeGithub}`).length);
  assert.ok(findSecrets('the password is hunter2-but-longer', { projectDir: dir }).length);
  assert.ok(findSecrets('API_KEY=abcd1234efgh5678').length);
  assert.equal(findSecrets('Use pnpm, not npm. Commit a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2 fixed it.').length, 0);
  assert.equal(findSecrets('The key lives in the CI secrets as STRIPE_KEY.').length, 0);
});

test('cli: refuses to keep a secret, and says why without echoing it', () => {
  const { dir } = repo();
  const r = nsit(dir, 'add', 'Staging uses key ' + fakeKey, '--why', 'tests need it');
  assert.equal(r.code, 2);
  assert.ok(!r.out.includes(fakeKey));
  assert.match(r.out, /Secrets are never kept/);
  assert.equal(new Store(dir).active().length, 0);
});

test('cli: keeps a rule with why, source and scope, and Claude Code frontmatter for the folder', () => {
  const { dir } = repo();
  const r = nsit(dir, 'add', 'Validate request bodies with zod in API handlers.', '--why', 'bad payloads crashed prod twice', '--who', 'Maria (tech lead)', '--paths', 'src/api/**', '--quote', 'all api handlers validate with zod');
  assert.equal(r.code, 0, r.out);
  const [item] = new Store(dir).active();
  const text = readFileSync(join(dir, item.file), 'utf8');
  assert.match(item.file, /^\.claude\/rules\/learned\//);
  assert.match(text, /^---\npaths:\n {2}- "src\/api\/\*\*"/);
  assert.match(text, /\*\*Why:\*\* bad payloads crashed prod twice/);
  assert.match(text, /\*\*Source:\*\* Maria \(tech lead\), \d{4}-\d{2}-\d{2}: "all api handlers validate with zod"/);
  assert.match(text, /\*\*Applies to:\*\* files matching `src\/api\/\*\*` only/);
});

test('cli: a contradicting instruction must say what it replaces, and the old line is rewritten in place', () => {
  const { dir } = repo();
  writeFileSync(join(dir, 'CLAUDE.md'), '# App\n\n- Run tests with `npx jest`.\n- Use 2 spaces.\n');
  const first = nsit(dir, 'add', 'Run tests with Vitest: `pnpm vitest run`.', '--why', 'we moved off Jest for ESM support');
  assert.equal(first.code, 3, first.out);
  assert.match(first.out, /CLAUDE\.md:3/);
  const second = nsit(dir, 'add', 'Run tests with Vitest: `pnpm vitest run`.', '--why', 'we moved off Jest for ESM support', '--replaces', 'CLAUDE.md:3');
  assert.equal(second.code, 0, second.out);
  const md = readFileSync(join(dir, 'CLAUDE.md'), 'utf8');
  assert.ok(!/jest/i.test(md.replace(/off Jest/, '')), md);
  assert.match(md, /^- Run tests with Vitest: `pnpm vitest run`\. Why: we moved off Jest for ESM support\. \(the user, \d{4}-\d{2}-\d{2}\)$/m);
  assert.equal(md.split('\n').length, 5);
  assert.match(readFileSync(join(dir, '.claude/never-say-it-twice/log.md'), 'utf8'), /replaced CLAUDE\.md:3 "- Run tests with `npx jest`\."/);
});

test('conditions: a tag, a merge and a date end an item; unknown text does not', () => {
  const { dir, git } = repo();
  const base = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir }).toString().trim();
  assert.equal(evaluate(dir, { until: 'tag:v2.0', base }).met, false);
  git('tag', 'v2.0');
  assert.equal(evaluate(dir, { until: 'tag:v2.0', base }).met, true);

  git('checkout', '-qb', 'redesign');
  assert.equal(evaluate(dir, { until: 'merged:redesign', base }).met, false, 'a fresh branch is not a merge');
  writeFileSync(join(dir, 'checkout.js'), 'new\n');
  git('add', '-A');
  git('commit', '-qm', 'redesign checkout');
  git('checkout', '-q', 'main');
  assert.equal(evaluate(dir, { until: 'merged:redesign', base }).met, false);
  git('merge', '-q', '--no-ff', 'redesign', '-m', 'Merge branch redesign');
  assert.equal(evaluate(dir, { until: 'merged:redesign', base }).met, true);

  assert.equal(evaluate(dir, { until: 'date:2000-01-01' }).met, true);
  assert.equal(evaluate(dir, { until: 'date:2999-01-01' }).met, false);
  assert.equal(evaluate(dir, { until: 'the design review is done' }).met, null);
});

test('stale: a renamed folder and a missing script are found, with the new name', () => {
  const { dir, git } = repo();
  mkdirSync(join(dir, 'src/handlers'), { recursive: true });
  writeFileSync(join(dir, 'src/handlers/user.js'), 'x\n');
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { 'test:unit': 'vitest' } }));
  writeFileSync(join(dir, 'CLAUDE.md'), '# App\n\n- API handlers live in `src/handlers/`.\n- Run `npm run test` before pushing.\n- Never edit `dist/`.\n');
  git('add', '-A');
  git('commit', '-qm', 'add handlers');
  git('mv', 'src/handlers', 'src/routes');
  git('commit', '-qm', 'rename handlers to routes');
  const stale = findStale(dir);
  const moved = stale.find((s) => s.token === 'src/handlers/');
  assert.ok(moved, JSON.stringify(stale));
  assert.equal(moved.suggestion, 'src/routes');
  const script = stale.find((s) => s.token === 'npm run test');
  assert.ok(script);
  assert.equal(script.suggestion, 'npm run test:unit');
  assert.ok(!stale.some((s) => s.token === 'dist/'), 'a prohibition about a missing folder is not stale');
});

test('guards: prohibitions written in CLAUDE.md block the exact action, not look-alikes', () => {
  const { dir } = repo();
  writeFileSync(join(dir, 'CLAUDE.md'), '# App\n\n- Never run `npm run db:reset`: it wipes the shared dev database.\n- Don\'t use `npm`, use `pnpm`.\n- Do not edit `src/generated/` by hand; run `pnpm gen`.\n');
  const p = prohibitions(dir);
  assert.ok(p.some((x) => x.command === 'npm run db:reset'));
  assert.ok(p.some((x) => x.command === 'npm'));
  assert.ok(p.some((x) => x.path === 'src/generated/'));
  assert.ok(!p.some((x) => x.command === 'pnpm' || x.command === 'pnpm gen'), JSON.stringify(p));
  const items = [];
  assert.ok(check({ tool: 'Bash', input: { command: 'npm run db:reset' }, projectDir: dir, items }));
  assert.ok(check({ tool: 'Bash', input: { command: 'cd api && npm install left-pad' }, projectDir: dir, items }));
  assert.equal(check({ tool: 'Bash', input: { command: 'pnpm install' }, projectDir: dir, items }), null);
  assert.equal(check({ tool: 'Bash', input: { command: 'rg "db:reset" src' }, projectDir: dir, items }), null);
  assert.ok(check({ tool: 'Edit', input: { file_path: join(dir, 'src/generated/api.ts') }, projectDir: dir, items }));
  assert.equal(check({ tool: 'Edit', input: { file_path: join(dir, 'src/app.ts') }, projectDir: dir, items }), null);
});

test('cli: enforce turns a written line into a block, and end lifts it', () => {
  const { dir } = repo();
  writeFileSync(join(dir, 'CLAUDE.md'), '# App\n\n- Deploys go through CI only.\n');
  const r = nsit(dir, 'enforce', 'CLAUDE.md:3', '--command', 'vercel deploy', '--why', 'manual deploys skipped the checks twice');
  assert.equal(r.code, 0, r.out);
  const items = new Store(dir).active();
  assert.ok(check({ tool: 'Bash', input: { command: 'vercel deploy --prod' }, projectDir: dir, items }));
  nsit(dir, 'end', items[0].id, '--reason', 'CI deploys moved to a GitHub Action');
  assert.equal(check({ tool: 'Bash', input: { command: 'vercel deploy --prod' }, projectDir: dir, items: new Store(dir).active() }), null);
  assert.ok(existsSync(join(dir, '.claude/never-say-it-twice/ended', `${items[0].id}.md`)));
});

test('cues: decisions and corrections are noticed; plain requests are not', () => {
  assert.ok(cues('From now on use pnpm, npm broke the lockfile twice').length);
  assert.ok(cues("Don't touch the checkout page until the redesign is merged").includes('temporary'));
  assert.ok(cues('I told you not to edit generated files').includes('correction'));
  assert.ok(cues('We decided to keep Postgres').includes('decision'));
  assert.deepEqual(cues('Can you fix the failing test?'), []);
  assert.deepEqual(cues('Add a dark mode toggle to the settings page.'), []);
});

test('similarity: replacing tools in the same family are related', () => {
  assert.ok(similarity('Run tests with `npx jest`.', 'We moved to Vitest for tests') >= 0.34);
  assert.ok(similarity('Use pnpm, not npm', 'Install packages with yarn') >= 0.34);
  assert.ok(similarity('Use pnpm, not npm', 'Indent with 2 spaces') < 0.34);
});

test('glob: folder patterns behave like Claude Code paths', () => {
  assert.ok(matches('src/api/users.ts', 'src/api/**'));
  assert.ok(matches('src/api/v1/users.ts', 'src/api/**/*.ts'));
  assert.ok(!matches('src/web/page.ts', 'src/api/**'));
  assert.ok(matches('src/generated/x.ts', 'src/generated/'));
  assert.ok(matches('a.ts', '*.{ts,js}'));
});

test('store: an item survives a round trip through its file', () => {
  const { dir } = repo();
  nsit(dir, 'add', 'Freeze the checkout page.', '--why', 'the redesign rewrites it', '--paths', 'src/checkout/**', '--until', 'merged:redesign', '--keep-both', 'x');
  const [item] = new Store(dir).active();
  assert.equal(item.until, 'merged:redesign');
  assert.deepEqual(item.paths, ['src/checkout/**']);
  assert.equal(item.why, 'the redesign rewrites it');
  renameSync(join(dir, item.file), join(dir, item.file));
});

test('conditions: plain words the model writes become checkable conditions', async () => {
  const { inferCondition } = await import('../../solution/lib/conditions.mjs');
  assert.equal(inferCondition('the redesign branch is merged'), 'merged:redesign');
  assert.equal(inferCondition('until `feature/checkout-v2` lands'), 'merged:feature/checkout-v2');
  assert.equal(inferCondition('v2.0 ships'), 'release:v2.0');
  assert.equal(inferCondition('2026-12-20'), 'date:2026-12-20');
  assert.equal(inferCondition('tag:v3'), 'tag:v3');
  assert.equal(inferCondition('the design review is done'), 'the design review is done');
});

test('review fixes: secrets in JSON, quoted .env values, every CLI argument', () => {
  const { dir } = repo();
  writeFileSync(join(dir, '.env'), 'DB_PASS="hunter2-but-longer" # staging\n');
  assert.ok(findSecrets('Staging uses {"password":"hunter2-longer"}').length);
  assert.ok(findSecrets('Use hunter2-but-longer', { projectDir: dir }).length);
  assert.equal(nsit(dir, 'add', 'A harmless rule', '--why', 'x', '--id', 'hunter2-but-longer').code, 2);
  const leaked = [];
  for (const f of ['.claude/never-say-it-twice/log.md', '.claude/never-say-it-twice/state.json']) {
    if (existsSync(join(dir, f)) && readFileSync(join(dir, f), 'utf8').includes('hunter2')) leaked.push(f);
  }
  assert.deepEqual(leaked, []);
});

test('review fixes: replacing a line that held a secret does not copy it into the log', () => {
  const { dir } = repo();
  writeFileSync(join(dir, 'CLAUDE.md'), `- Deploy with token ${fakeGithub}\n`);
  const r = nsit(dir, 'add', 'Deploy through CI only', '--why', 'rotation', '--replaces', 'CLAUDE.md:1');
  assert.equal(r.code, 0, r.out);
  assert.ok(!readFileSync(join(dir, '.claude/never-say-it-twice/log.md'), 'utf8').includes(fakeGithub));
});

test('review fixes: shell parsing blocks real runs and lets data through', () => {
  const { dir } = repo();
  writeFileSync(join(dir, 'CLAUDE.md'), "- Never run `npm run db:reset`: it wipes the shared database.\n- Don't edit `src/generated/`, regenerate with `npm run gen`.\n");
  const items = [];
  const bash = (command) => check({ tool: 'Bash', input: { command }, projectDir: dir, items });
  assert.ok(bash('nsit list; npm run db:reset'));
  assert.ok(bash('echo hello\nnpm run db:reset'));
  assert.ok(bash('npm "run" db:reset'));
  assert.equal(bash('printf "hello; npm run db:reset --help"'), null);
  assert.equal(bash('git commit -m "never npm run db:reset again"'), null);
  assert.equal(bash('npm run gen'), null, 'the allowed alternative is not blocked');
  assert.ok(bash("sed -i '' 's/a/b/' src/generated/api.ts"));
  assert.ok(bash('echo x > src/generated/api.ts'));
  assert.equal(check({ tool: 'Read', input: { file_path: join(dir, 'src/generated/api.ts') }, projectDir: dir, items }), null, 'reading is never blocked');
});

test('review fixes: a prohibition in a folder CLAUDE.md applies to that folder', () => {
  const { dir } = repo();
  mkdirSync(join(dir, 'apps/api'), { recursive: true });
  writeFileSync(join(dir, 'apps/api/CLAUDE.md'), "- Don't edit `generated/` by hand.\n- Never run `npm publish` here.\n");
  const items = [];
  assert.ok(check({ tool: 'Edit', input: { file_path: join(dir, 'apps/api/generated/a.ts') }, projectDir: dir, items }));
  assert.equal(check({ tool: 'Edit', input: { file_path: join(dir, 'generated/a.ts') }, projectDir: dir, items }), null);
  assert.ok(check({ tool: 'Bash', input: { command: 'cd apps/api && npm publish' }, projectDir: dir, items }));
  assert.equal(check({ tool: 'Bash', input: { command: 'npm publish' }, projectDir: dir, items }), null);
});

test('review fixes: merged is not met on the branch itself; prereleases come before the release', async () => {
  const { compareVersions } = await import('../../solution/lib/conditions.mjs');
  const { dir, git } = repo();
  const base = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir }).toString().trim();
  git('checkout', '-qb', 'redesign');
  writeFileSync(join(dir, 'x.js'), '1\n');
  git('add', '-A');
  git('commit', '-qm', 'wip');
  assert.equal(evaluate(dir, { until: 'merged:redesign', base }).met, false);
  assert.ok(compareVersions('2.0.0-beta.1', '2.0.0') < 0);
  assert.ok(compareVersions('2.0.1', '2.0.0') > 0);
});

test('review fixes: brace globs stay whole; replacing several lines removes the right ones', async () => {
  const { list } = await import('../../solution/lib/cli.mjs');
  assert.deepEqual(list('src/*.{ts,js},lib/**'), ['src/*.{ts,js}', 'lib/**']);
  const { dir } = repo();
  writeFileSync(join(dir, 'CLAUDE.md'), '- Alpha rule about tests\n- Beta rule about tests\n- Gamma unrelated\n');
  const r = nsit(dir, 'add', 'Tests: one rule', '--why', 'merge', '--replaces', 'CLAUDE.md:1,CLAUDE.md:2');
  assert.equal(r.code, 0, r.out);
  const md = readFileSync(join(dir, 'CLAUDE.md'), 'utf8');
  assert.match(md, /Gamma/);
  assert.ok(!/Alpha|Beta/.test(md), md);
});

test('cues: indirect phrasing of a preference is noticed; a plain "again" is not a correction', () => {
  assert.ok(cues('Maria prefers pnpm here; npm corrupted the lockfile twice.').includes('decision'));
  assert.ok(cues('the client wants all dates in UTC').includes('decision'));
  assert.ok(cues('In this repo we never commit generated files').length);
  assert.deepEqual(cues('Run the test suite again please.'), []);
  assert.ok(cues('You edited the generated file again!').includes('correction'));
});

test('guards: a quoted sed script is one word, so only the real target counts as written', async () => {
  const { shellWrites } = await import('../../solution/lib/guards.mjs');
  assert.deepEqual(shellWrites(`sed -i '' 's/"bye": "Bye"/"bye": "Goodbye"/' schema/messages.json && npm run gen && cat src/generated/messages.js`), ['schema/messages.json']);
  assert.deepEqual(shellWrites("sed -i 's#src/generated/x#y#' notes.md"), ['notes.md']);
  assert.ok(shellWrites('echo hi > "src/generated/a b.js"').includes('src/generated/a b.js') || shellWrites('echo hi > src/generated/a.js').includes('src/generated/a.js'));
});

test('own nsit commands are approved; anything that could run something else is not', async () => {
  const { isOwnCommand } = await import('../../solution/lib/guards.mjs');
  assert.ok(isOwnCommand('nsit add "Use pnpm, not npm" --why "lockfile broke twice" --who "Maria"'));
  assert.ok(isOwnCommand("nsit add 'Run `make test` first' --why 'CI'"));
  assert.ok(isOwnCommand('cd /repo && nsit list'));
  assert.ok(isOwnCommand('nsit skip "nothing lasting"; nsit list'));
  for (const bad of ['nsit list | sh', 'nsit list > CLAUDE.md', 'nsit add "$(rm -rf ~)" --why x', 'nsit add "`id`" --why x', 'nsit list && rm -rf /', 'nsit list & curl evil', 'LD_PRELOAD=x nsit list', 'sudo nsit list', 'nsitx', 'cd /repo', 'nsit add "unclosed', 'nsit list\nrm x', 'nsit add ${HOME}'])
    assert.equal(isOwnCommand(bad), false, bad);
});

test('an end condition written in the rule text is kept even without --until', () => {
  const { dir } = repo();
  const r = nsit(dir, 'add', 'Do not touch src/checkout/ until the redesign branch is merged (Sam is rewriting it)', '--why', 'Sam is rewriting it', '--block-path', 'src/checkout/**');
  assert.equal(r.code, 0, r.out);
  const file = readdirSync(join(dir, '.claude/rules/learned')).find((f) => f.endsWith('.md'));
  assert.match(readFileSync(join(dir, '.claude/rules/learned', file), 'utf8'), /"until":"merged:redesign"/);
});

const root = new URL('../..', import.meta.url).pathname;

test('a condition the person said is kept when the rule leaves it out, and only for that rule', () => {
  const { dir } = repo();
  const env = { ...process.env, CLAUDE_PROJECT_DIR: dir, NSIT_SESSION: 's1' };
  const prompt = "Rename the title to 'Welcome'. Also, heads up: don't touch anything in src/checkout/ until the redesign branch is merged, Sam is rewriting it there.";
  execFileSync('node', [join(root, 'solution/lib/hook.mjs'), 'UserPromptSubmit'], { input: JSON.stringify({ session_id: 's1', prompt, cwd: dir }), env, cwd: dir });
  const add = (...a) => execFileSync('node', [join(root, 'solution/lib/nsit.mjs'), dir, 'add', ...a], { env, cwd: dir }).toString();
  add('Do not touch anything in src/checkout/ (Sam is rewriting it)', '--why', 'Sam is rewriting it', '--block-path', 'src/checkout/**');
  add('Use pnpm, not npm', '--why', 'lockfile');
  const files = readdirSync(join(dir, '.claude/rules/learned')).map((f) => readFileSync(join(dir, '.claude/rules/learned', f), 'utf8'));
  assert.match(files.find((t) => /checkout/.test(t)), /"until":"merged:redesign"/);
  assert.doesNotMatch(files.find((t) => /pnpm/.test(t)), /"until"/);
});

test('a failure hidden behind `; echo $?` or a pipe is still noticed, and paired with what worked', () => {
  const { dir } = repo();
  const env = { ...process.env, CLAUDE_PROJECT_DIR: dir, NSIT_SESSION: 's1' };
  const hook = (event, payload) => execFileSync('node', [join(root, 'solution/lib/hook.mjs'), event], { input: JSON.stringify({ session_id: 's1', cwd: dir, ...payload }), env, cwd: dir }).toString();
  const masked = hook('PostToolUse', { tool_name: 'Bash', tool_input: { command: 'npm test 2>&1; echo "EXIT: $?"' }, tool_response: { stdout: 'not ok 1 - the test database is up\n# fail 1\nEXIT: 1' } });
  assert.equal(masked.trim(), '');
  const worked = hook('PostToolUse', { tool_name: 'Bash', tool_input: { command: './scripts/test.sh' }, tool_response: { stdout: '# pass 2\n# fail 0' } });
  assert.match(worked, /nsit learn/);
  assert.match(worked, /npm test/);
  const both = hook('PostToolUse', { tool_name: 'Bash', tool_input: { command: 'npm test; echo "exit=$?"; sh scripts/run.sh; echo "exit=$?"' }, tool_response: { stdout: 'exit=1\nexit=0' } });
  assert.match(both, /sh scripts\/run\.sh/);
  const fine = hook('PostToolUse', { tool_name: 'Bash', tool_input: { command: 'npm run build | tail -5' }, tool_response: { stdout: 'built in 2s' } });
  assert.equal(fine.trim(), '');
});

test('secrets said in words are caught; saying where a secret lives is fine', () => {
  assert.ok(findSecrets('the staging password is hunter2-staging-pw').length);
  assert.ok(findSecrets('the password for staging is S3cret!pw').length);
  assert.equal(findSecrets('the password is stored in 1Password').length, 0);
  assert.equal(findSecrets('the token is in the CI secrets').length, 0);
  assert.equal(findSecrets('use password authentication for staging').length, 0);
});

test('the allowed alternative in a prohibition is never blocked', () => {
  const { dir } = repo();
  writeFileSync(join(dir, 'CLAUDE.md'), [
    '- Never edit src/generated/ by hand; change schema/messages.json and run `npm run gen`.',
    '- Never run `npm run db:reset`: it wipes the shared database. Use `npm run db:migrate`.',
    "- Don't use `npm install` but `pnpm install`.",
    '- Never use `yarn` - use `pnpm` instead.',
  ].join('\n') + '\n');
  const bash = (command) => check({ tool: 'Bash', input: { command }, projectDir: dir, items: [] });
  assert.equal(bash('npm run gen'), null);
  assert.equal(bash('npm run db:migrate'), null);
  assert.equal(bash('pnpm install'), null);
  assert.equal(bash('pnpm add dayjs'), null);
  assert.ok(bash('npm run db:reset'));
  assert.ok(bash('npm install left-pad'));
  assert.ok(bash('yarn add dayjs'));
});
