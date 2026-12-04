// Per-session scratch the hooks share with the CLI. Holds commands and short, redacted error lines,
// never the conversation itself, and only for the last few sessions.
import { existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { redact } from './secrets.mjs';
import { PLUGIN_DIR } from './store.mjs';

const KEEP_SESSIONS = 10;

export function load(projectDir) {
  try {
    return JSON.parse(readFileSync(join(projectDir, PLUGIN_DIR, 'state.json'), 'utf8'));
  } catch {
    return { current: null, sessions: {}, breaks: {} };
  }
}

export function save(projectDir, state) {
  const dir = join(projectDir, PLUGIN_DIR);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  // Session scratch is local to this checkout: what the project remembers is in the .md files, which are committed.
  const ignore = join(dir, '.gitignore');
  if (!existsSync(ignore)) writeFileSync(ignore, 'state.json\nstate.json.*\nstate.lock\nerrors.log\n');
  const ids = Object.keys(state.sessions).sort((a, b) => (state.sessions[a].started || '').localeCompare(state.sessions[b].started || ''));
  for (const id of ids.slice(0, Math.max(0, ids.length - KEEP_SESSIONS))) delete state.sessions[id];
  const tmp = join(dir, `state.json.${process.pid}`);
  writeFileSync(tmp, `${redact(JSON.stringify(state, null, 2), { projectDir })}\n`);
  renameSync(tmp, join(dir, 'state.json'));
}

export function session(state, id) {
  const key = id || state.current || 'unknown';
  state.sessions[key] ||= { started: new Date().toISOString(), turn: 0, cues: [], recorded: 0, failures: [], shown: [], loaded: [], nudged: [] };
  return state.sessions[key];
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// Read-modify-write under a lock, so hooks running at the same time and the CLI don't lose each other's change.
export function update(projectDir, fn) {
  const dir = join(projectDir, PLUGIN_DIR);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const lock = join(dir, 'state.lock');
  let locked = false;
  for (let i = 0; i < 100 && !locked; i++) {
    try { mkdirSync(lock); locked = true; } catch {
      try { if (Date.now() - statSync(lock).mtimeMs > 5000) rmdirSync(lock); } catch { /* gone already */ }
      sleep(20);
    }
  }
  try {
    const state = load(projectDir);
    const result = fn(state);
    save(projectDir, state);
    return result;
  } finally {
    if (locked) try { rmdirSync(lock); } catch { /* already released */ }
  }
}

export const sessionId = (state) => process.env.NSIT_SESSION || state.current;
