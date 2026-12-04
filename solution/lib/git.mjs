import { execFileSync } from 'node:child_process';

export function git(dir, args, { timeout = 3000 } = {}) {
  try {
    return execFileSync('git', args, { cwd: dir, encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

export const isRepo = (dir) => git(dir, ['rev-parse', '--is-inside-work-tree']) === 'true';
export const head = (dir) => git(dir, ['rev-parse', 'HEAD']);
export const userName = (dir) => git(dir, ['config', 'user.name']) || null;

export function refExists(dir, ref) {
  return git(dir, ['rev-parse', '--verify', '--quiet', ref]) !== null;
}

export function isAncestor(dir, a, b) {
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', a, b], { cwd: dir, stdio: 'ignore', timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

// Old path -> new path for every rename git has seen, newest first.
export function renames(dir) {
  const out = git(dir, ['log', '--diff-filter=R', '--name-status', '-M', '--format=%h %as', '-n', '500'], { timeout: 5000 });
  if (!out) return [];
  const result = [];
  let commit = null;
  for (const line of out.split('\n')) {
    const header = line.match(/^([0-9a-f]{4,}) (\d{4}-\d{2}-\d{2})$/);
    if (header) { commit = { sha: header[1], date: header[2] }; continue; }
    const m = line.match(/^R\d*\t(.+)\t(.+)$/);
    if (m && commit) result.push({ from: m[1], to: m[2], ...commit });
  }
  return result;
}

// Every path git saw deleted (newest deletion wins), in one call.
export function deletions(dir) {
  const out = git(dir, ['log', '--diff-filter=D', '--name-only', '--format=@%h %as', '-n', '300'], { timeout: 5000 });
  const map = new Map();
  if (!out) return map;
  let commit = null;
  for (const line of out.split('\n')) {
    if (line.startsWith('@')) { const [sha, date] = line.slice(1).split(' '); commit = { sha, date }; continue; }
    if (line && commit && !map.has(line)) map.set(line, commit);
  }
  return map;
}
