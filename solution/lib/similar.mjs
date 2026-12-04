// Finds instructions about the same thing, so a new one replaces an old one instead of contradicting it.

const STOP = new Set('a an the and or but of to in on at for with by from as is are was were be been it its this that these those we you they i our your use using used always never dont don\'t do not no should must only all any when then than instead rather file files project code run runs make sure please'.split(' '));

// Tools that replace each other: "we moved to Vitest" is about the same thing as "run tests with Jest".
const FAMILIES = {
  'test-runner': 'jest vitest mocha jasmine ava tap pest phpunit pytest unittest rspec minitest karma cypress playwright',
  'package-manager': 'npm pnpm yarn bun composer pip poetry uv pipenv',
  'linter': 'eslint biome oxlint tslint jshint standard phpstan larastan psalm rector pint ruff flake8 pylint rubocop',
  'formatter': 'prettier biome dprint black isort pint php-cs-fixer rustfmt gofmt',
  'bundler': 'webpack vite esbuild rollup parcel turbopack rspack tsup',
  'database': 'mysql mariadb postgres postgresql pgsql sqlite mongodb redis',
  'runtime': 'node nodejs deno bun',
  'container': 'docker podman sail compose',
  'http-client': 'axios fetch got ky superagent guzzle requests httpx',
  'dates': 'moment dayjs date-fns luxon carbon',
  'css': 'tailwind tailwindcss bootstrap sass scss less css-modules styled-components emotion',
  'state': 'redux zustand mobx pinia vuex jotai recoil',
  'orm': 'prisma drizzle typeorm sequelize knex eloquent doctrine sqlalchemy',
  'branching': 'main master develop dev trunk',
};
const FAMILY_OF = new Map();
for (const [family, words] of Object.entries(FAMILIES)) for (const w of words.split(' ')) FAMILY_OF.set(w, family);

export function tokens(text) {
  const out = [];
  for (const raw of String(text || '').toLowerCase().replace(/`/g, ' ').split(/[^a-z0-9@._/:-]+/)) {
    const t = raw.replace(/^[._:-]+|[._:-]+$/g, '');
    if (t.length <= 1 || STOP.has(t)) continue;
    out.push(t);
    if (FAMILY_OF.has(t)) out.push(`~${FAMILY_OF.get(t)}`);
  }
  return out;
}

// Things a rule is about: backticked tokens and tool-like words weigh more than prose.
export function subjects(text) {
  const found = new Set();
  for (const [, code] of String(text || '').matchAll(/`([^`]+)`/g)) {
    for (const t of tokens(code)) found.add(t);
  }
  return found;
}

export function similarity(a, b) {
  const ta = new Set(tokens(a));
  const tb = new Set(tokens(b));
  if (!ta.size || !tb.size) return 0;
  const shared = [...ta].filter((t) => tb.has(t)).length;
  const jaccard = shared / new Set([...ta, ...tb]).size;
  const sa = subjects(a);
  const sb = subjects(b);
  const sharedSubject = [...sa].some((t) => sb.has(t) || tb.has(t)) || [...sb].some((t) => ta.has(t));
  const sharedFamily = [...ta].some((t) => t.startsWith('~') && tb.has(t));
  return Math.min(1, jaccard + (sharedSubject ? 0.25 : 0) + (sharedFamily ? 0.3 : 0));
}

export const normalise = (text) => tokens(text).join(' ');
