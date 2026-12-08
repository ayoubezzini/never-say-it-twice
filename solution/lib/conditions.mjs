// "Until" conditions: when one is met, the item it belongs to ends by itself.
// met: true (ended), false (still applies) or null (not machine-checkable: the model is asked at session start).
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { git, isAncestor, refExists } from './git.mjs';

export const CONDITION_HELP = [
  'date:YYYY-MM-DD        on or after that day',
  'tag:<name>             a git tag exists (a release shipped)',
  'merged:<branch>        that branch is merged into the current branch',
  'commit:<regex>         a commit after the item was kept has a matching message',
  'exists:<path>          a file or folder now exists',
  'gone:<path>            a file or folder no longer exists',
  'version:<x.y.z>        the project version (package.json, composer.json, pyproject.toml, Cargo.toml) reached it',
  'release:<x.y.z>        that release shipped: a tag of that version exists, or the project version reached it',
];

// Plain words the model often writes, turned into a condition the plugin can check by itself.
export function inferCondition(text) {
  const t = String(text || '').trim().replace(/^until\s+/i, '');
  if (parseCondition(t).type !== 'text') return t;
  let m = t.match(/^(\d{4}-\d{2}-\d{2})$/) || t.match(/\b(?:on|after|by)\s+(\d{4}-\d{2}-\d{2})\b/);
  if (m) return `date:${m[1]}`;
  m = t.match(/[`'"]?([A-Za-z0-9][\w./-]*)[`'"]?(?:\s+branch)?\s+(?:is|gets|has been|was|lands?|is\s+finally)?\s*(?:merged|lands)\b/i)
    || t.match(/\bmerg(?:e|ing)\s+(?:of\s+)?(?:the\s+)?[`'"]?([A-Za-z0-9][\w./-]*)[`'"]?(?:\s+branch)?/i);
  if (m && !/^(?:it|this|that|pr|the|branch)$/i.test(m[1])) return `merged:${m[1]}`;
  m = t.match(/\b(v?\d+\.\d+(?:\.\d+)?)\b/);
  if (m && /\b(?:ship|ships|shipped|release|released|is out|goes out|tagged|launch)/i.test(t)) return `release:${m[1]}`;
  return t;
}

// A checkable end condition written inside a rule's own words ("... until the redesign branch is merged"),
// for when it was not passed as --until. Only a condition the plugin can check counts.
export function impliedCondition(text) {
  const all = String(text || '');
  for (const m of all.matchAll(/\b(?:until|till|as long as|while)\s+([^.;:()\n]{3,80})/gi)) {
    const clause = m[1].replace(/,.*$/, '').trim();
    const c = inferCondition(clause);
    if (parseCondition(c).type === 'text') continue;
    const start = Math.max(all.lastIndexOf('.', m.index), all.lastIndexOf('!', m.index), all.lastIndexOf('?', m.index), all.lastIndexOf('\n', m.index)) + 1;
    const ends = ['.', '!', '?', '\n'].map((ch) => all.indexOf(ch, m.index + m[0].length)).filter((i) => i !== -1);
    const sentence = all.slice(start, ends.length ? Math.min(...ends) : all.length).trim();
    return { until: c, until_text: `until ${clause}`, sentence };
  }
  return null;
}

const STOP = new Set(['that', 'this', 'with', 'from', 'there', 'their', 'have', 'will', 'should', 'would', 'about', 'until', 'merged', 'branch', 'also', 'when', 'what', 'then', 'them', 'they', 'into', 'only', 'just', 'dont', "don't", 'never', 'always', 'heads']);
const words = (t) => new Set(String(t).toLowerCase().split(/[^a-z0-9_./-]+/).map((w) => w.replace(/[./-]+$/, '')).filter((w) => w.length >= 4 && !STOP.has(w)));

// Is this rule about the sentence the condition came from? At least two real words in common.
export function sameSubject(ruleText, sentence) {
  const a = words(ruleText);
  let shared = 0;
  for (const w of words(sentence)) if (a.has(w)) shared++;
  return shared >= 2;
}

// Semver-like: 2.0.0-beta.1 comes before 2.0.0.
export function compareVersions(a, b) {
  const [ca, pa = ''] = String(a).replace(/^v/, '').split('-', 2);
  const [cb, pb = ''] = String(b).replace(/^v/, '').split('-', 2);
  const na = ca.split('.').map((n) => parseInt(n, 10) || 0);
  const nb = cb.split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(na.length, nb.length); i++) {
    if ((na[i] || 0) !== (nb[i] || 0)) return (na[i] || 0) - (nb[i] || 0);
  }
  if (pa && !pb) return -1;
  if (!pa && pb) return 1;
  return pa.localeCompare(pb, undefined, { numeric: true });
}

export function projectVersion(dir) {
  for (const file of ['package.json', 'composer.json']) {
    try {
      const v = JSON.parse(readFileSync(join(dir, file), 'utf8')).version;
      if (v) return { version: String(v), file };
    } catch { /* not there */ }
  }
  for (const file of ['pyproject.toml', 'Cargo.toml']) {
    try {
      const m = readFileSync(join(dir, file), 'utf8').match(/^\s*version\s*=\s*["']([^"']+)["']/m);
      if (m) return { version: m[1], file };
    } catch { /* not there */ }
  }
  const tag = git(dir, ['describe', '--tags', '--abbrev=0']);
  if (tag) return { version: tag.replace(/^v/, ''), file: 'the latest git tag' };
  return null;
}

export function parseCondition(text) {
  const m = String(text || '').trim().match(/^(date|tag|merged|commit|exists|gone|version|release):\s*(.+)$/i);
  if (!m) return { type: 'text', value: String(text || '').trim() };
  return { type: m[1].toLowerCase(), value: m[2].trim() };
}

export function describeCondition(text) {
  const { type, value } = parseCondition(text);
  switch (type) {
    case 'date': return `until ${value}`;
    case 'tag': return `until the tag \`${value}\` exists`;
    case 'merged': return `until \`${value}\` is merged`;
    case 'commit': return `until a commit matching \`${value}\` lands`;
    case 'exists': return `until \`${value}\` exists`;
    case 'gone': return `until \`${value}\` is gone`;
    case 'version': return `until the project version reaches ${value}`;
    case 'release': return `until release ${value} ships`;
    default: return `until ${value}`;
  }
}

// item: { until, created, base } where base is the commit HEAD pointed at when the item was kept.
export function evaluate(dir, item, today = new Date().toISOString().slice(0, 10)) {
  const { type, value } = parseCondition(item.until);
  switch (type) {
    case 'date':
      return { met: today >= value, detail: today >= value ? `${value} has passed` : null };
    case 'tag': {
      const met = refExists(dir, `refs/tags/${value}`) || refExists(dir, `refs/tags/v${value.replace(/^v/, '')}`);
      return { met, detail: met ? `the tag ${value} now exists` : null };
    }
    case 'merged': {
      // Still working on that branch: it is not merged anywhere yet.
      const current = git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']);
      if (current === value || current === value.replace(/^origin\//, '')) return { met: false, detail: null };
      const refs = [value, `origin/${value}`, `refs/heads/${value}`];
      for (const ref of refs) {
        if (!refExists(dir, ref)) continue;
        const tip = git(dir, ['rev-parse', ref]);
        // A branch with no commits of its own since the item was kept is trivially "merged": that is not the event.
        if (item.base && tip && isAncestor(dir, tip, item.base)) continue;
        if (isAncestor(dir, ref, 'HEAD')) return { met: true, detail: `${value} is merged into the current branch` };
      }
      const range = item.base ? [`${item.base}..HEAD`] : ['-n', '200'];
      const log = git(dir, ['log', ...range, '--merges', '--format=%s %b']) || '';
      const name = value.replace(/^origin\//, '');
      if (log.split('\n').some((l) => l.includes(name))) return { met: true, detail: `a merge of ${value} landed` };
      return { met: false, detail: null };
    }
    case 'commit': {
      let re;
      try { re = new RegExp(value, 'i'); } catch { return { met: null, detail: 'the pattern is not a valid regex' }; }
      const range = item.base ? [`${item.base}..HEAD`] : ['-n', '200'];
      const log = git(dir, ['log', ...range, '--format=%h %s']) || '';
      const hit = log.split('\n').find((l) => re.test(l));
      return { met: !!hit, detail: hit ? `commit ${hit}` : null };
    }
    case 'exists': {
      const met = existsSync(isAbsolute(value) ? value : join(dir, value));
      return { met, detail: met ? `${value} now exists` : null };
    }
    case 'gone': {
      const met = !existsSync(isAbsolute(value) ? value : join(dir, value));
      return { met, detail: met ? `${value} is gone` : null };
    }
    case 'version': {
      const v = projectVersion(dir);
      if (!v) return { met: null, detail: 'no project version found' };
      const met = compareVersions(v.version, value.replace(/^v/, '')) >= 0;
      return { met, detail: met ? `${v.file} says ${v.version}` : null };
    }
    case 'release': {
      const v = value.replace(/^v/, '');
      if (refExists(dir, `refs/tags/v${v}`) || refExists(dir, `refs/tags/${v}`)) return { met: true, detail: `the tag for ${v} exists` };
      const pv = projectVersion(dir);
      if (pv && pv.file !== 'the latest git tag' && compareVersions(pv.version, v) >= 0) return { met: true, detail: `${pv.file} says ${pv.version}` };
      return { met: false, detail: null };
    }
    default:
      return { met: null, detail: null };
  }
}
