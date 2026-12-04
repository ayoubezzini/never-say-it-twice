// Instructions that went stale because the code moved: a path that was renamed or deleted,
// or a script that no longer exists. Only reports what it can prove, so it never cries wolf.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { deletions, isRepo, renames } from './git.mjs';
import { contentLines, instructionFiles } from './instructions.mjs';

const NEGATED = /\b(?:never|don'?t|do not|avoid|no longer|instead of|not)\b/i;

function scripts(dir) {
  const found = {};
  try { found.npm = Object.keys(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).scripts || {}); } catch { /* none */ }
  try { found.composer = Object.keys(JSON.parse(readFileSync(join(dir, 'composer.json'), 'utf8')).scripts || {}); } catch { /* none */ }
  try {
    const mk = readFileSync(join(dir, 'Makefile'), 'utf8');
    found.make = [...mk.matchAll(/^([A-Za-z0-9_.-]+)\s*:(?!=)/gm)].map((m) => m[1]);
  } catch { /* none */ }
  return found;
}

const NPM_BUILTINS = new Set(['install', 'i', 'ci', 'add', 'remove', 'rm', 'update', 'up', 'exec', 'dlx', 'x', 'init', 'create', 'link', 'publish', 'audit', 'outdated', 'why', 'list', 'ls', 'store', 'config', 'login', 'version', 'pack', 'prune', 'dedupe', 'rebuild', 'help', 'import', 'patch', 'env', 'setup', 'self-update', 'upgrade', 'global', 'cache', 'info', 'view', 'workspace', 'workspaces']);
const COMPOSER_BUILTINS = new Set(['install', 'update', 'require', 'remove', 'dump-autoload', 'dumpautoload', 'show', 'outdated', 'validate', 'create-project', 'config', 'global', 'exec', 'run-script', 'run', 'init', 'search', 'self-update', 'diagnose', 'audit', 'why', 'depends', 'prohibits', 'licenses', 'status', 'archive', 'bump', 'reinstall', 'check-platform-reqs', 'fund', 'clear-cache', 'list', 'help']);

function missingScript(command, known) {
  let m = command.match(/^(npm|pnpm|yarn|bun)\s+(run\s+)?([A-Za-z0-9:_.-]+)/);
  if (m && known.npm) {
    const [, manager, viaRun, name] = m;
    const lifecycle = ['test', 't', 'start', 'stop', 'restart'].includes(name);
    const builtin = !viaRun && (NPM_BUILTINS.has(name) || (manager === 'npm' && !lifecycle));
    const script = name === 't' ? 'test' : name;
    if (!builtin && !known.npm.includes(script)) return { tool: 'package.json', name: script, have: known.npm };
  }
  m = command.match(/^composer\s+(?:run(?:-script)?\s+)?([A-Za-z0-9:_.-]+)/);
  if (m && known.composer && !COMPOSER_BUILTINS.has(m[1]) && !known.composer.includes(m[1])) return { tool: 'composer.json', name: m[1], have: known.composer };
  m = command.match(/^make\s+([A-Za-z0-9_.-]+)/);
  if (m && known.make && !known.make.includes(m[1])) return { tool: 'Makefile', name: m[1], have: known.make };
  return null;
}

function closest(name, options) {
  const score = (o) => {
    if (o.includes(name) || name.includes(o)) return 0.5;
    const a = new Set(name.split(/[:_.-]/));
    const b = new Set(o.split(/[:_.-]/));
    return [...a].filter((x) => b.has(x)).length / new Set([...a, ...b]).size;
  };
  const best = options.map((o) => [o, score(o)]).sort((x, y) => y[1] - x[1])[0];
  return best && best[1] > 0 ? best[0] : null;
}

const PATH_TOKEN = /^(?:\.{0,2}\/)?[A-Za-z0-9_@.-]+(?:\/[A-Za-z0-9_@.-]+)+\/?$|^[A-Za-z0-9_-]+\.[A-Za-z0-9]{1,6}$/;

export function findStale(projectDir) {
  const problems = [];
  const repo = isRepo(projectDir);
  const moved = repo ? renames(projectDir) : [];
  const deleted = repo ? deletions(projectDir) : new Map();
  const known = scripts(projectDir);
  for (const file of instructionFiles(projectDir)) {
    for (const { line, text } of contentLines(file.abs)) {
      if (NEGATED.test(text)) continue;
      for (const [, token] of text.matchAll(/`([^`\n]+)`/g)) {
        const command = token.trim();
        const script = missingScript(command, known);
        if (script) {
          const suggestion = closest(script.name, script.have);
          problems.push({
            file: file.rel, line, text: text.trim(), token: command,
            problem: `\`${script.name}\` is not defined in ${script.tool}`,
            suggestion: suggestion ? command.replace(script.name, suggestion) : null,
          });
          continue;
        }
        if (!PATH_TOKEN.test(command) || /^https?:/.test(command) || command.includes('*')) continue;
        const clean = command.replace(/^\.\//, '').replace(/\/$/, '');
        if (existsSync(join(projectDir, clean)) || existsSync(join(dirname(file.abs), clean))) continue;
        const rename = moved.find((r) => r.from === clean || r.from.startsWith(`${clean}/`));
        if (rename) {
          const to = rename.from === clean ? rename.to : rename.to.slice(0, rename.to.length - (rename.from.length - clean.length));
          if (!existsSync(join(projectDir, to))) continue;
          problems.push({
            file: file.rel, line, text: text.trim(), token: command,
            problem: `\`${clean}\` was moved to \`${to}\` (commit ${rename.sha}, ${rename.date})`,
            suggestion: to,
          });
          continue;
        }
        const gone = deleted.get(clean) || [...deleted.entries()].find(([p]) => p.startsWith(`${clean}/`))?.[1];
        if (gone) {
          problems.push({
            file: file.rel, line, text: text.trim(), token: command,
            problem: `\`${clean}\` was deleted (commit ${gone.sha}, ${gone.date})`,
            suggestion: null,
          });
        }
      }
    }
  }
  return problems;
}
