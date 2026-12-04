// The instruction files Claude Code loads for a project, and the lines in them.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { git } from './git.mjs';

const SKIP_DIRS = new Set(['node_modules', 'vendor', '.git', 'dist', 'build', '.next', 'target', '.venv', 'venv', 'coverage', 'storage']);
const NAMES = new Set(['CLAUDE.md', 'CLAUDE.local.md', 'Claude.md', 'claude.md']);

const cache = new Map();

// In a git repo, ask git (fast on any size); otherwise walk, with a budget so a huge tree can't stall a hook.
export function instructionFiles(projectDir, { maxDepth = 4 } = {}) {
  if (cache.has(projectDir)) return cache.get(projectDir);
  const listed = git(projectDir, ['ls-files', '-co', '--exclude-standard', '--', '*CLAUDE.md', '*CLAUDE.local.md', '*Claude.md', '*claude.md', '.claude/rules/*.md'], { timeout: 4000 });
  if (listed !== null) {
    const rels = new Set(listed.split('\n').filter(Boolean).filter((r) => !/(^|\/)(node_modules|vendor)\//.test(r)));
    for (const local of ['CLAUDE.local.md']) if (existsSync(join(projectDir, local))) rels.add(local);
    const result = [...rels].filter((r) => existsSync(join(projectDir, r))).map((rel) => ({ abs: join(projectDir, rel), rel }));
    cache.set(projectDir, result);
    return result;
  }
  let budget = 2000;
  const files = [];
  const walk = (dir, depth) => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (budget-- <= 0) return;
      const path = join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name === '.claude' && depth === 0) { walkRules(join(path, 'rules')); continue; }
        if (depth < maxDepth && !SKIP_DIRS.has(e.name) && !e.name.startsWith('.')) walk(path, depth + 1);
      } else if (NAMES.has(e.name)) {
        files.push(path);
      }
    }
  };
  const walkRules = (dir) => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const path = join(dir, e.name);
      if (e.isDirectory()) walkRules(path);
      else if (e.name.endsWith('.md')) files.push(path);
    }
  };
  walk(projectDir, 0);
  const result = files.map((abs) => ({ abs, rel: relative(projectDir, abs) }));
  cache.set(projectDir, result);
  return result;
}

export const forgetInstructionFiles = (projectDir) => cache.delete(projectDir);

export function readLines(abs) {
  try {
    if (statSync(abs).size > 512 * 1024) return [];
    return readFileSync(abs, 'utf8').split('\n');
  } catch {
    return [];
  }
}

// Lines of an instruction file that carry meaning: not frontmatter, not blank, not headings, not code fences.
export function contentLines(abs) {
  const lines = readLines(abs);
  const out = [];
  let inFront = lines[0] === '---';
  let inFence = false;
  lines.forEach((text, i) => {
    if (inFront) { if (i > 0 && text === '---') inFront = false; return; }
    if (/^\s*```/.test(text)) { inFence = !inFence; return; }
    if (inFence || !text.trim() || /^\s*#/.test(text) || /^\s*<!--/.test(text)) return;
    out.push({ line: i + 1, text });
  });
  return out;
}
