// Turns written rules into checks on actions. Three sources:
//   1. kept items with an `enforce` block (set by `nsit enforce` or `nsit add --block-*`);
//   2. learned facts with a `failed` command (handled in hooks.mjs: stopped once per session, not blocked);
//   3. prohibitions already written in the project's instructions ("never run `db:reset`", "don't edit `src/gen/`"),
//      when the line names exactly what not to do.
import { dirname, isAbsolute, relative } from 'node:path';
import { matches, matchesAny } from './glob.mjs';
import { instructionFiles, readLines } from './instructions.mjs';

const PROHIBITION = /\b(?:never|don'?t|do not|must not|mustn'?t|should not|shouldn'?t|not allowed to|avoid|forbidden)\b/i;
const EDIT_VERB = /\b(?:edit|modify|change|touch|write|rewrite|update|hand-edit|alter|delete|remove)\b/i;
const RUN_VERB = /\b(?:run|use|call|execute|invoke|type|start)\b/i;
const MUTATING_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

// Splits a shell line into simple commands, each a list of words, respecting quotes: `printf "a; b"` is one
// command with two words.
export function tokenize(command) {
  const commands = [];
  let words = [];
  let word = '';
  let inWord = false;
  let quote = null;
  const s = String(command || '');
  const endWord = () => { if (inWord) words.push(word); word = ''; inWord = false; };
  const endCommand = () => { endWord(); if (words.length) commands.push(words); words = []; };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (c === quote) quote = null;
      else if (c === '\\' && quote === '"' && i + 1 < s.length) word += s[++i];
      else word += c;
      continue;
    }
    if (c === "'" || c === '"') { quote = c; inWord = true; continue; }
    if (c === '\\' && i + 1 < s.length) { word += s[++i]; inWord = true; continue; }
    if (c === ';' || c === '\n' || c === '|' || c === '&' || c === '(' || c === ')') { endCommand(); continue; }
    if (c === ' ' || c === '\t') { endWord(); continue; }
    word += c;
    inWord = true;
  }
  endCommand();
  return commands.map((w) => {
    let i = 0;
    while (i < w.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[i])) i++;
    while (i < w.length && /^(?:sudo|time|command|exec|env|nohup)$/.test(w[i])) i++;
    return w.slice(i);
  }).filter((w) => w.length);
}

export const splitCommands = (command) => tokenize(command).map((w) => w.join(' '));

// True only for a plain call of the plugin's own `nsit` command (optionally after `cd <dir> &&`), with nothing that
// could run anything else: no pipes, redirections, background jobs, subshells, command substitution or env prefixes.
// The hook approves these, so recording a decision never waits on a permission prompt nobody will answer.
export function isOwnCommand(command) {
  const s = String(command || '').trim();
  if (!s || s.length > 8000) return false;
  let quote = null;
  const segments = [];
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote === "'") { if (c === "'") quote = null; cur += c; continue; }
    if (c === '`' || (c === '$' && (s[i + 1] === '(' || s[i + 1] === '{'))) return false;
    if (quote === '"') {
      if (c === '\\' && i + 1 < s.length) { cur += c + s[++i]; continue; }
      if (c === '"') quote = null;
      cur += c;
      continue;
    }
    if (c === "'" || c === '"') { quote = c; cur += c; continue; }
    if (c === '\\') {
      if (s[i + 1] === '\n') { i++; cur += ' '; continue; }
      cur += c + (s[i + 1] ?? '');
      i++;
      continue;
    }
    if (c === '&' && s[i + 1] === '&') { segments.push(cur); cur = ''; i++; continue; }
    if (c === ';') { segments.push(cur); cur = ''; continue; }
    if ('|&<>()\n{}'.includes(c)) return false;
    cur += c;
  }
  if (quote) return false;
  segments.push(cur);
  const parts = segments.map((p) => p.trim());
  if (parts.some((p) => !p)) return false;
  return parts.some((p) => /^nsit(?:\s|$)/.test(p)) && parts.every((p) => /^nsit(?:\s|$)/.test(p) || /^cd\s+\S+$/.test(p));
}

// The text inside quotes is data (an echo, a commit message, a grep pattern), not a command to run.
function isDataCommand(part) {
  return /^(?:echo|printf|grep|rg|ag|git (?:commit|log|grep|show)|cat|less|head|tail|nsit)\b/.test(part);
}

export function commandMatches(command, pattern) {
  if (!pattern) return false;
  if (pattern.startsWith('re:')) {
    try { return new RegExp(pattern.slice(3)).test(command); } catch { return false; }
  }
  const want = splitCommands(pattern)[0] || pattern.trim();
  return splitCommands(command).some((part) => !isDataCommand(part) && (part === want || part.startsWith(`${want} `)));
}

// Files a shell command would change: redirections, tee, sed -i, rm, mv, cp, touch, truncate.
export function shellWrites(command) {
  const targets = [];
  for (const m of String(command || '').matchAll(/(?:^|[^<>&0-9])>{1,2}\s*([^\s;&|]+)/g)) targets.push(m[1]);
  for (const words of tokenize(command)) {
    const tool = words[0];
    const args = words.slice(1).filter((w) => w && !w.startsWith('-'));
    if (tool === 'tee' || tool === 'rm' || tool === 'touch' || tool === 'truncate' || tool === 'unlink') targets.push(...args);
    if ((tool === 'sed' || tool === 'perl') && words.some((w) => /^-[a-z]*i/.test(w))) targets.push(...args.slice(1));
    if ((tool === 'mv' || tool === 'cp' || tool === 'install' || tool === 'ln') && args.length >= 2) targets.push(...(tool === 'mv' ? args : args.slice(-1)));
  }
  return targets.map((t) => t.replace(/^['"]|['"]$/g, '').replace(/^\.\//, ''));
}

function looksLikeCommand(token) {
  return /\s/.test(token) || /^(?:npm|pnpm|yarn|bun|npx|node|php|composer|python3?|pip|cargo|go|make|docker|git|rails|bundle|artisan|pytest|jest|vitest|terraform|kubectl|rm|vercel|heroku|fly|psql|mysql)\b/.test(token);
}

function looksLikePath(token) {
  return /\//.test(token) || /^[\w.-]+\.\w{1,6}$/.test(token);
}

// The clause that holds the prohibition, up to its first boundary: "Don't edit `gen/`, regenerate with `npm run gen`"
// forbids editing gen/, nothing about npm run gen.
function forbiddenClause(text) {
  const start = text.search(PROHIBITION);
  const rest = text.slice(start);
  // Punctuation inside backticks (`db:reset`, `a.b`) is part of a name, not the end of the clause.
  const masked = rest.replace(/`[^`]*`/g, (m) => 'x'.repeat(m.length));
  const stop = masked.search(/[,;:.](?:\s|$)|\s[—–-]\s/);
  let clause = stop === -1 ? rest : rest.slice(0, stop);
  // "Never use `npm` but `pnpm`": what comes after the first named thing and a turn word is the alternative.
  const firstTick = clause.indexOf('`');
  const afterToken = firstTick === -1 ? -1 : clause.indexOf('`', firstTick + 1);
  if (afterToken !== -1) {
    const turn = clause.slice(afterToken + 1).search(/\b(?:instead|prefer|but|unless|except|rather)\b/i);
    if (turn !== -1) clause = clause.slice(0, afterToken + 1 + turn);
  }
  return clause.includes('`') ? clause : null;
}

let prohibitionCache = null;

export function prohibitions(projectDir) {
  if (prohibitionCache?.dir === projectDir) return prohibitionCache.list;
  const found = [];
  for (const file of instructionFiles(projectDir)) {
    // The plugin's own items carry their exact block already; their prose is not parsed again.
    if (file.rel.startsWith('.claude/never-say-it-twice') || file.rel.startsWith('.claude/rules/learned/')) continue;
    // A CLAUDE.md in a subfolder speaks about that folder; rules files speak from the project root.
    const base = /CLAUDE(\.local)?\.md$/i.test(file.rel) ? dirname(file.rel) : '.';
    let inFront = false;
    let inFence = false;
    readLines(file.abs).forEach((text, i) => {
      if (i === 0 && text === '---') { inFront = true; return; }
      if (inFront) { if (text === '---') inFront = false; return; }
      if (/^\s*```/.test(text)) { inFence = !inFence; return; }
      if (inFence || !PROHIBITION.test(text)) return;
      const clause = forbiddenClause(text);
      if (!clause) return;
      for (const [, token] of clause.matchAll(/`([^`\n]+)`/g)) {
        const t = token.trim();
        const source = `${file.rel}:${i + 1}`;
        const scope = base === '.' ? null : base;
        if (looksLikePath(t) && EDIT_VERB.test(clause)) {
          const path = t.replace(/^\.\//, '');
          found.push({ source, text: text.trim().replace(/^[-*#\s]+/, ''), kind: 'path', path: scope && !path.startsWith(`${scope}/`) ? `${scope}/${path}` : path });
        } else if (looksLikeCommand(t) && (RUN_VERB.test(clause) || !EDIT_VERB.test(clause))) {
          found.push({ source, text: text.trim().replace(/^[-*#\s]+/, ''), kind: 'command', command: t, scope });
        }
      }
    });
  }
  prohibitionCache = { dir: projectDir, list: found };
  return found;
}

const inside = (rel) => rel && !rel.startsWith('..') && !isAbsolute(rel);

function commandInScope(command, scope, cwdRel) {
  if (!scope) return true;
  if (cwdRel && (cwdRel === scope || cwdRel.startsWith(`${scope}/`))) return true;
  return splitCommands(command).some((p) => p.split(' ').some((w) => w.replace(/^\.\//, '').startsWith(scope)));
}

// What, if anything, blocks this tool call. Returns { reason, id } or null.
export function check({ tool, input, projectDir, items, cwd }) {
  const isShell = tool === 'Bash';
  const command = isShell ? String(input?.command || '') : '';
  const filePath = input?.file_path || input?.notebook_path;
  const rel = filePath ? relative(projectDir, isAbsolute(filePath) ? filePath : `${cwd || projectDir}/${filePath}`) : null;
  const cwdRel = cwd ? relative(projectDir, cwd) : '';
  const edits = MUTATING_TOOLS.has(tool) && inside(rel) ? [rel] : [];
  if (isShell) {
    for (const t of shellWrites(command)) {
      const r = relative(projectDir, isAbsolute(t) ? t : `${cwd || projectDir}/${t}`);
      if (inside(r)) edits.push(r);
    }
  }
  const newText = [input?.content, input?.new_string, ...(input?.edits || []).map((e) => e.new_string)].filter(Boolean).join('\n');

  for (const item of items) {
    const e = item.enforce;
    if (!e) continue;
    const scoped = item.paths?.length ? item.paths : null;
    if (e.command && isShell && commandMatches(command, e.command)) {
      const inPlace = !scoped || scoped.some((p) => commandInScope(command, p.replace(/\/?\*.*$/, ''), cwdRel));
      if (inPlace) return { id: item.id, reason: `Blocked by a project rule: ${item.title}. ${item.text === item.title ? '' : `${item.text} `}Why: ${item.why || 'see the rule'}. (Kept in ${item.file}.) Do not try another way around it; if the person wants an exception, ask them.` };
    }
    if (e.path) {
      const hit = edits.find((r) => matches(r, e.path) && (!e.content || (() => { try { return new RegExp(e.content).test(newText); } catch { return false; } })()));
      if (hit) return { id: item.id, reason: `Blocked by a project rule: ${item.title}. ${item.text === item.title ? '' : `${item.text} `}Why: ${item.why || 'see the rule'}. (Kept in ${item.file}; ${hit} is covered by \`${e.path}\`.) If the person wants an exception, ask them.` };
    }
  }

  for (const p of prohibitions(projectDir)) {
    if (p.kind === 'command' && isShell && commandMatches(command, p.command) && commandInScope(command, p.scope, cwdRel)) {
      return { id: `instruction:${p.source}`, reason: `Blocked: the project's instructions say "${p.text}" (${p.source}). Follow that instead. If the person explicitly wants an exception this time, ask them.` };
    }
    if (p.kind === 'path') {
      const hit = edits.find((r) => matchesAny(r, [p.path]));
      if (hit) return { id: `instruction:${p.source}`, reason: `Blocked: the project's instructions say "${p.text}" (${p.source}), and ${hit} is covered by it. If the person explicitly wants an exception this time, ask them.` };
    }
  }
  return null;
}
