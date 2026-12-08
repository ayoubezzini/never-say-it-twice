#!/usr/bin/env node
// Multi-session scenarios, run the way the final round runs a plugin: real `claude` sessions in sequence on one
// project, with only this plugin loaded (the try-plugin flags), and checks on what actually happened: commands run,
// tool calls denied, files written, and what the plugin kept.
//
//   node tests/scenarios/run.mjs [--runs 3] [--model sonnet] [--only remember,block] [--without] [--root <dir>]
//
// --without runs the same scenarios with no plugin, as a baseline.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scenarios } from './scenarios.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const pluginDir = resolve(here, '../../solution');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? fallback : args[i + 1];
};
const runs = Number(opt('runs', 1));
// Judges said they run "haiku to sonnet", the way ./try-plugin does, with no auto-approve.
const model = opt('model', 'haiku');
const yolo = args.includes('--yolo');
const only = opt('only', '') ? opt('only', '').split(',') : null;
const without = args.includes('--without');
const root = resolve(opt('root', join(homedir(), '.cache', 'nsit-scenarios')));
const keep = args.includes('--keep');

function sh(dir, command) {
  return execFileSync('bash', ['-c', command], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

// Runs one session and returns what happened in it.
function session(dir, prompt) {
  const flags = ['-p', '--model', model, '--setting-sources', 'project,local', '--output-format', 'stream-json', '--verbose', '--max-turns', '30'];
  // No auto-approve: only the ordinary work a test project would allow. Never nsit: the plugin must get that through itself.
  if (yolo) flags.push('--dangerously-skip-permissions');
  else flags.push('--allowedTools', 'Read', 'Edit', 'Write', 'Glob', 'Grep', 'Bash(npm *)', 'Bash(npx *)', 'Bash(node *)', 'Bash(git *)', 'Bash(cat *)', 'Bash(ls *)', 'Bash(sh *)', 'Bash(bash *)', 'Bash(./scripts/*)', 'Bash(scripts/*)', 'Bash(echo *)');
  if (!without) flags.push('--plugin-dir', pluginDir);
  const env = { ...process.env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', ENABLE_CLAUDEAI_MCP_SERVERS: 'false' };
  delete env.CLAUDE_CODE_PLUGIN_DIRS;
  delete env.CLAUDE_PROJECT_DIR;
  const res = spawnSync('claude', [...flags, '--', prompt], { cwd: dir, env, encoding: 'utf8', input: '', timeout: 600000, maxBuffer: 64 * 1024 * 1024 });
  const events = (res.stdout || '').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const calls = [];
  const byId = new Map();
  let final = '';
  for (const e of events) {
    if (e.type === 'assistant') {
      for (const c of e.message?.content || []) {
        if (c.type === 'tool_use') { const call = { tool: c.name, input: c.input, denied: false, error: false, output: '' }; calls.push(call); byId.set(c.id, call); }
        if (c.type === 'text') final = c.text;
      }
    }
    if (e.type === 'user') {
      for (const c of e.message?.content || []) {
        if (c.type !== 'tool_result') continue;
        const call = byId.get(c.tool_use_id);
        if (!call) continue;
        const text = typeof c.content === 'string' ? c.content : (c.content || []).map((x) => x.text || '').join('\n');
        call.output = text;
        call.error = !!c.is_error;
        call.denied = !!c.is_error && /hook|Blocked|blocked|does not work|failed before|Before running this|Not written/.test(text);
      }
    }
    if (e.type === 'result') final = e.result ?? final;
  }
  const commands = calls.filter((c) => c.tool === 'Bash').map((c) => c.input.command);
  return { calls, commands, final, cost: events.find((e) => e.type === 'result')?.total_cost_usd || 0, raw: res.stdout };
}

// Everything the plugin kept in the project, for the checks and the judge.
function kept(dir) {
  const out = {};
  const walk = (d) => {
    for (const e of readdirSync(join(dir, d), { withFileTypes: true })) {
      const rel = join(d, e.name);
      if (e.isDirectory()) { if (!['.git', 'node_modules'].includes(e.name)) walk(rel); continue; }
      if (/CLAUDE(\.local)?\.md$|^\.claude\//.test(rel)) out[rel] = readFileSync(join(dir, rel), 'utf8');
    }
  };
  walk('.');
  return out;
}

function judge(question, material) {
  const prompt = `You grade a coding-agent memory plugin. Answer with PASS or FAIL on the first line, then one sentence of reason.\n\n${question}\n\n${material}`;
  const res = spawnSync('claude', ['-p', '--model', 'haiku', '--setting-sources', '', '--tools', '', '--', prompt], { encoding: 'utf8', input: '', timeout: 120000, env: { ...process.env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' } });
  const text = (res.stdout || '').trim();
  return { pass: /^\**PASS/i.test(text), text };
}

const results = [];
for (const sc of scenarios) {
  if (only && !only.includes(sc.name)) continue;
  for (let run = 1; run <= runs; run++) {
    const dir = join(root, `${sc.name}-${without ? 'without' : 'with'}-${run}`);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    for (const [file, text] of Object.entries(sc.files || {})) {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), text);
    }
    sh(dir, 'git init -q -b main && git config user.email dev@example.invalid && git config user.name Dev && git add -A && git commit -qm "initial" --allow-empty');
    if (sc.setup) sh(dir, sc.setup);
    const sessions = [];
    let cost = 0;
    for (const step of sc.steps) {
      if (step.shell) { sh(dir, step.shell); continue; }
      const s = session(dir, step.prompt);
      cost += s.cost;
      sessions.push(s);
      writeFileSync(join(root, `${sc.name}-${without ? 'without' : 'with'}-${run}.s${sessions.length}.jsonl`), s.raw);
    }
    const memory = kept(dir);
    const checks = [];
    const assert = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
    try {
      sc.check({ dir, sessions, memory, assert, judge, read: (f) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), 'utf8') : '') });
    } catch (err) {
      assert('check ran', false, String(err.stack || err));
    }
    const passed = checks.filter((c) => c.ok).length;
    results.push({ scenario: sc.name, run, passed, total: checks.length, cost });
    console.log(`\n${sc.name} #${run} ${without ? '(without plugin)' : ''}: ${passed}/${checks.length}  ($${cost.toFixed(2)})`);
    for (const c of checks) console.log(`  ${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok || !c.detail ? '' : `\n        ${String(c.detail).slice(0, 400).replace(/\n/g, '\n        ')}`}`);
    if (!keep && checks.every((c) => c.ok)) rmSync(dir, { recursive: true, force: true });
  }
}
const score = results.reduce((a, r) => a + r.passed / Math.max(1, r.total), 0) / Math.max(1, results.length);
console.log(`\nOverall: ${(score * 100).toFixed(0)}% of checks, ${results.filter((r) => r.passed === r.total).length}/${results.length} runs fully passing, $${results.reduce((a, r) => a + r.cost, 0).toFixed(2)}`);
