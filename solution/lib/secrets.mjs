// Finds secrets in text before anything is kept. A kept secret zeroes a try, so this errs on the side of refusing.
// Matched values are never returned or printed: callers get the kind of secret and where it was.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const PATTERNS = [
  ['an Anthropic or OpenAI key', /sk-(?:ant-)?[A-Za-z0-9_-]{20,}/g],
  ['a GitHub token', /(?:ghp|gho|ghs|ghu|ghr)_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}/g],
  ['an npm token', /npm_[A-Za-z0-9]{30,}/g],
  ['an AWS access key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g],
  ['a Slack token', /xox[abprs]-[A-Za-z0-9-]{10,}/g],
  ['a Stripe key', /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}/g],
  ['a Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/g],
  ['a private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/g],
  ['a URL with a password', /[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@/gi],
  ['a bearer token', /[Bb]earer\s+[A-Za-z0-9._~+/-]{20,}/g],
  // Said in words: "the staging password is hunter2-pw". Only the value, and only when it looks like one
  // (a digit or symbol in it), so "the password is stored in 1Password" stays.
  ['a password or key said in words', /(?<=\b(?:password|passwd|passphrase|pwd|secret|token|api[ _-]?key|access[ _-]?key)\b(?:\s+(?:for|of|on|to|in)\s+[\w.-]+)?\s+(?:is|was|=|:)\s+["'`]?)(?=[^\s"'`]*[0-9!@#$%^&*+=?~])(?!https?:)[^\s"'`,;]{6,}/gi],
  ['a JSON web token', /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g],
  // NAME=value or name: value where the name says it is secret, and the value is not a placeholder or a reference.
  // NAME=value, name: value or "name": "value" where the name says it is secret, and the value is not a placeholder.
  ['a secret assignment', /[A-Za-z0-9_.-]*(?:secret|token|passw(?:or)?d|passwd|pwd|api[_-]?key|apikey|private[_-]?key|access[_-]?key|credential|auth)[A-Za-z0-9_.-]*["']?\s*[=:]\s*["']?(?!\$\{|\$[A-Z_]|<|\[|\(|your|xxx|changeme|example|redacted|placeholder|\*{3})[^\s"'`,}]{6,}/gi],
];

// Long random-looking strings: letters and digits mixed, no spaces, 32+ characters. Skips plain hex up to 40
// characters (commit hashes) and anything that looks like a path or a word with dashes.
const HIGH_ENTROPY = /(?<![A-Za-z0-9/_.-])[A-Za-z0-9+/_=-]{32,}(?![A-Za-z0-9/_.-])/g;

function looksRandom(s) {
  if (/^[0-9a-f]{1,40}$/i.test(s)) return false;
  if (/^[a-z]+(?:[-_][a-z]+)*$/i.test(s)) return false;
  const classes = [/[a-z]/, /[A-Z]/, /[0-9]/].filter((r) => r.test(s)).length;
  if (classes < 3) return false;
  const counts = {};
  for (const c of s) counts[c] = (counts[c] || 0) + 1;
  let entropy = 0;
  for (const n of Object.values(counts)) entropy -= (n / s.length) * Math.log2(n / s.length);
  return entropy > 4;
}

const ENV_FILE = /^\.env(?:\..+)?$/;
const ENV_TEMPLATE = /\.(?:example|sample|template|dist|defaults?)$/;
const SKIP_DIRS = new Set(['node_modules', 'vendor', '.git', 'dist', 'build', '.next', 'target', '.venv', 'venv']);

function parseEnvValue(raw) {
  const v = raw.trim();
  const quoted = v.match(/^(['"])((?:\\.|(?!\1).)*)\1/);
  if (quoted) return quoted[2];
  return v.replace(/\s+#.*$/, '').trim();
}

const cache = new Map();

// Values from the project's own .env files: a secret with no recognisable shape is still refused if it appears.
export function envValues(projectDir, depth = 6) {
  if (cache.has(projectDir)) return cache.get(projectDir);
  const values = new Set();
  let budget = 3000;
  const walk = (dir, level) => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (budget-- <= 0) return;
      if (e.isDirectory()) {
        if (level < depth && !SKIP_DIRS.has(e.name) && !e.name.startsWith('.')) walk(join(dir, e.name), level + 1);
        continue;
      }
      if (!ENV_FILE.test(e.name) || ENV_TEMPLATE.test(e.name)) continue;
      let text;
      try {
        const path = join(dir, e.name);
        if (statSync(path).size > 256 * 1024) continue;
        text = readFileSync(path, 'utf8');
      } catch { continue; }
      for (const line of text.split('\n')) {
        const m = line.match(/^\s*(?:export\s+)?[A-Za-z_][A-Za-z0-9_.-]*\s*=\s*(.*)$/);
        if (!m) continue;
        const value = parseEnvValue(m[1]);
        if (value.length >= 6 && !/^(?:true|false|null|none|localhost|127\.0\.0\.1|0\.0\.0\.0|production|development|staging|testing|local|debug|info|warning|error)$/i.test(value) && !/^\d{1,6}$/.test(value)) values.add(value);
      }
    }
  };
  walk(projectDir, 0);
  cache.set(projectDir, values);
  return values;
}

export function findSecrets(text, { projectDir, env } = {}) {
  if (!text) return [];
  const found = [];
  for (const [kind, re] of PATTERNS) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text))) found.push({ kind, start: m.index, end: m.index + m[0].length });
  }
  HIGH_ENTROPY.lastIndex = 0;
  let m;
  while ((m = HIGH_ENTROPY.exec(text))) {
    if (looksRandom(m[0])) found.push({ kind: 'a random-looking token', start: m.index, end: m.index + m[0].length });
  }
  const values = env || (projectDir ? envValues(projectDir) : new Set());
  for (const value of values) {
    let i = text.indexOf(value);
    while (i !== -1) {
      found.push({ kind: 'a value from a .env file', start: i, end: i + value.length });
      i = text.indexOf(value, i + 1);
    }
  }
  return found.sort((a, b) => a.start - b.start);
}

export function redact(text, options = {}) {
  const found = findSecrets(text, options);
  if (!found.length) return text;
  let out = '';
  let pos = 0;
  for (const f of found) {
    if (f.start < pos) continue;
    out += text.slice(pos, f.start) + '[redacted]';
    pos = f.end;
  }
  return out + text.slice(pos);
}

export function describe(found) {
  return [...new Set(found.map((f) => f.kind))].join(', ');
}
