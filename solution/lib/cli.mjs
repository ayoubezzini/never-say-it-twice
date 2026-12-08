// nsit: the one way the model changes the project's memory. Every write goes through here, so every item
// gets the same shape (rule, why, source, scope), no secret is ever kept, and nothing is kept twice.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import { CONDITION_HELP, evaluate, impliedCondition, inferCondition, parseCondition, sameSubject } from './conditions.mjs';
import { head, isRepo, userName } from './git.mjs';
import { contentLines, instructionFiles, readLines } from './instructions.mjs';
import { describe, findSecrets } from './secrets.mjs';
import { similarity } from './similar.mjs';
import { findStale } from './stale.mjs';
import * as stateFile from './state.mjs';
import { ENDED_DIR, Store, slugify, today } from './store.mjs';

const HELP = `nsit: keep what this project's person tells you, so they never say it twice.

  nsit add "<the rule, one or two sentences>" --why "<reason>" [options]
      --who "<name>"            who decided (default: the user)
      --quote "<their words>"   a short quote of what they said
      --title "<short title>"
      --paths "src/api/**,lib/x"    applies only to these files (omit: everywhere)
      --on-command "git commit"     bring it up only when this command runs
      --on-task "release,changelog" bring it up only when the task mentions these
      --until "<condition>"     ends by itself when the condition is met, one of:
${CONDITION_HELP.map((c) => `                                  ${c}`).join('\n')}
                                (or plain words: shown at session start for you to judge)
      --block-command "<cmd>"   block this command from now on
      --block-path "<glob>"     block edits to these files from now on
      --replaces "<id or file:line>"   this replaces an older instruction (it is rewritten in place)
      --keep-both "<reason>"    keep it even though a similar instruction exists
  nsit learn "<how it really works>" --failed "<cmd that fails>" --works "<cmd that works>" --why "<what the error was>"
  nsit enforce <id or file:line> (--command "<cmd>" | --path "<glob>") [--why "<reason>"]
  nsit end <id> --reason "<why it no longer applies>"
  nsit skip "<why there is nothing to keep>"
  nsit list            what is kept, and where
  nsit check           conditions, stale instructions, duplicates, secrets
`;

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) args[key] = true;
      else { args[key] = next; i++; }
    } else args._.push(a);
  }
  return args;
}

// Splits on commas, except inside braces: "src/*.{ts,js},lib/**" is two patterns.
export function list(v) {
  if (typeof v !== 'string') return [];
  const out = [];
  let depth = 0;
  let cur = '';
  for (const c of v) {
    if (c === '{') depth++;
    if (c === '}') depth = Math.max(0, depth - 1);
    if (c === ',' && depth === 0) { out.push(cur); cur = ''; continue; }
    cur += c;
  }
  out.push(cur);
  return out.map((x) => x.trim()).filter(Boolean);
}

class Refusal extends Error {
  constructor(message, code = 2) { super(message); this.code = code; }
}

function refuseSecrets(dir, fields) {
  const text = fields.filter((f) => typeof f === 'string').join('\n');
  const found = findSecrets(text, { projectDir: dir });
  if (found.length) {
    throw new Refusal(`Not saved: it contains ${describe(found)}. Secrets are never kept. Rewrite it to say where the secret lives (for example "the key is in the CI secrets"), without the value, and run the command again.`);
  }
}

function currentSession(dir) {
  return stateFile.sessionId(stateFile.load(dir));
}

function markRecorded(dir, what) {
  stateFile.update(dir, (state) => {
    const s = stateFile.session(state, stateFile.sessionId(state));
    s.recorded = Date.now();
    s.last_recorded = what;
  });
}

// Lines in the project's own instructions, and kept items, that say something about the same thing.
function related(dir, store, text, exclude = new Set()) {
  const hits = [];
  for (const item of store.active()) {
    if (exclude.has(item.id)) continue;
    const score = similarity(text, `${item.title} ${item.text}`);
    if (score >= 0.34) hits.push({ ref: item.id, where: item.file, text: `${item.title}: ${item.text}`.slice(0, 200), score });
  }
  for (const file of instructionFiles(dir)) {
    if (file.rel.startsWith('.claude/rules/learned/') || file.rel.startsWith('.claude/never-say-it-twice/')) continue;
    for (const { line, text: lineText } of contentLines(file.abs)) {
      const ref = `${file.rel}:${line}`;
      if (exclude.has(ref)) continue;
      const score = similarity(text, lineText);
      if (score >= 0.34) hits.push({ ref, where: ref, text: lineText.trim().slice(0, 200), score });
    }
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, 5);
}

function replaceLine(dir, ref, newLine) {
  const m = ref.match(/^(.+):(\d+)$/);
  if (!m) return null;
  if (isAbsolute(m[1])) m[1] = relative(dir, m[1]);
  const abs = join(dir, m[1]);
  if (!existsSync(abs)) throw new Refusal(`Not saved: ${m[1]} does not exist.`);
  const lines = readFileSync(abs, 'utf8').split('\n');
  const n = Number(m[2]) - 1;
  if (n < 0 || n >= lines.length) throw new Refusal(`Not saved: ${m[1]} has no line ${m[2]}.`);
  const old = lines[n];
  const bullet = old.match(/^(\s*(?:[-*+]|\d+\.)\s+)/)?.[1] || (old.trim() ? '' : '- ');
  lines[n] = `${bullet}${newLine}`;
  writeFileSync(abs, lines.join('\n'));
  return { file: m[1], line: m[2], old: old.trim() };
}

function inlineLine(item) {
  const parts = [item.text.replace(/\s+/g, ' ').trim().replace(/([^.!?])$/, '$1.')];
  if (item.why) parts.push(`Why: ${item.why.replace(/\.$/, '')}.`);
  parts.push(`(${[item.who || 'the user', item.created].join(', ')})`);
  return parts.join(' ');
}

function cmdAdd(dir, args, { learned = false } = {}) {
  const text = args._.slice(1).join(' ').trim();
  if (!text) throw new Refusal('Not saved: give the rule itself, for example: nsit add "Use pnpm, not npm" --why "the lockfile is pnpm-lock.yaml"');
  if (!args.why || args.why === true) throw new Refusal('Not saved: add --why "<the reason>". A rule without its reason gets broken or kept after it stops making sense. If the user gave no reason, write what you understood it to be and say so.');
  for (const opt of ['until']) {
    if (args[opt] && parseCondition(args[opt]).type === 'text' && /^(?:date|tag|merged|commit|exists|gone|version)\b/i.test(args[opt])) {
      throw new Refusal(`Not saved: --until "${args[opt]}" looks like a condition but is not one. Use one of:\n${CONDITION_HELP.join('\n')}`);
    }
  }
  refuseSecrets(dir, [text, args.why, args.who, args.quote, args.title, args.paths, args['on-command'], args['on-task'], args.until, args['block-command'], args['block-path'], args.failed, args.works]);

  const store = new Store(dir);
  const replaces = list(args.replaces);
  const title = shortTitle((typeof args.title === 'string' && args.title) || text);
  const item = {
    id: null,
    kind: learned ? 'fact' : (args.until ? 'temporary' : 'rule'),
    title,
    text,
    why: args.why,
    who: (typeof args.who === 'string' && args.who) || 'the user',
    quote: typeof args.quote === 'string' ? args.quote.slice(0, 240) : undefined,
    created: today(),
    session: currentSession(dir) || undefined,
    base: isRepo(dir) ? head(dir) || undefined : undefined,
    paths: list(args.paths),
    on_command: list(args['on-command']),
    on_task: list(args['on-task']),
    until: typeof args.until === 'string' ? inferCondition(args.until) : undefined,
    until_text: typeof args.until === 'string' && inferCondition(args.until) !== args.until ? args.until : undefined,
    status: 'active',
  };
  // The condition is often written into the rule itself and left out of --until; keep it checkable anyway.
  if (!item.until && !learned) {
    const implied = impliedCondition(text);
    if (implied) Object.assign(item, { until: implied.until, until_text: implied.until_text, kind: 'temporary' });
  }
  // Or it was in the person's message and the rule left it out: keep it when the rule is about that same sentence.
  if (!item.until && !learned) {
    const said = stateFile.session(stateFile.load(dir), stateFile.sessionId(stateFile.load(dir))).implied;
    if (said?.until && sameSubject(text, said.sentence)) Object.assign(item, { until: said.until, until_text: said.until_text, kind: 'temporary' });
  }
  if (!item.paths.length) delete item.paths;
  if (!item.on_command.length) delete item.on_command;
  if (!item.on_task.length) delete item.on_task;
  if (learned) {
    if (typeof args.failed === 'string') item.failed = args.failed;
    if (typeof args.works === 'string') item.works = args.works;
  }
  if (typeof args['block-command'] === 'string') item.enforce = { command: args['block-command'], since: today() };
  if (typeof args['block-path'] === 'string') item.enforce = { path: args['block-path'], since: today() };

  const conflicts = related(dir, store, `${title} ${text} ${args.failed || ''} ${args.works || ''}`, new Set(replaces));
  if (conflicts.length && !replaces.length && !args['keep-both']) {
    const lines = conflicts.map((c) => `  ${c.ref}   ${c.text}`).join('\n');
    throw new Refusal(`Not saved yet: these instructions are about the same thing:\n${lines}\n\nIf the new one replaces one of them, run the same command with --replaces "<ref>" (it is rewritten in place, so nothing contradicts it). If it is different, add --keep-both "<how they differ>".`, 3);
  }

  const done = [];
  const fileRefs = replaces.filter((r) => /:\d+$/.test(r));
  const itemRefs = replaces.filter((r) => !/:\d+$/.test(r));
  if (fileRefs.length) {
    // The old instruction lives in one of the project's own files: the new one takes its place there, so it keeps one home.
    if (item.paths || item.on_command || item.on_task || item.until || item.enforce || item.failed) {
      // Scoped, temporary or enforced items need their own file; the old line goes. Bottom-up, so line numbers hold.
      for (const ref of [...fileRefs].sort(byLineDesc)) {
        const r = replaceLine(dir, ref, '');
        dropEmptyLine(dir, r);
        done.push(`removed ${r.file}:${r.line} ("${r.old}")`);
        store.log(`removed ${r.file}:${r.line} "${r.old}" (replaced by the new item below)`);
      }
      item.replaces = fileRefs.map((r) => `${r}`);
    } else {
      const [first, ...rest] = fileRefs;
      rest.sort(byLineDesc);
      // Remove the other lines first (bottom-up), so the line we rewrite keeps its number.
      const removed = [];
      for (const ref of rest.filter((x) => sameFile(x, first) ? lineOf(x) > lineOf(first) : true)) {
        const x = replaceLine(dir, ref, '');
        dropEmptyLine(dir, x);
        removed.push(x);
      }
      const r = replaceLine(dir, first, inlineLine(item));
      store.log(`replaced ${r.file}:${r.line} "${r.old}" with "${inlineLine(item)}" (source: ${item.who}${item.quote ? `, "${item.quote}"` : ''}${item.session ? `, session ${item.session.slice(0, 8)}` : ''})`);
      done.push(`rewrote ${r.file}:${r.line} in place (was: "${r.old}")`);
      for (const ref of rest.filter((x) => sameFile(x, first) && lineOf(x) < lineOf(first))) {
        const x = replaceLine(dir, ref, '');
        dropEmptyLine(dir, x);
        removed.push(x);
      }
      for (const x of removed) {
        done.push(`removed ${x.file}:${x.line} ("${x.old}")`);
        store.log(`removed ${x.file}:${x.line} "${x.old}" (same subject as ${r.file}:${r.line})`);
      }
      for (const id of itemRefs) endReplaced(store, id, `${r.file}:${r.line}`, done);
      markRecorded(dir, `${r.file}:${r.line}`);
      return `Saved. ${done.join('; ')}.\nTell the user in one line what you kept and where.`;
    }
  }

  if (!item.until_text) delete item.until_text;
  item.id = store.uniqueId(slugify(args.id || title.split(/\s+/).slice(0, 6).join(' ')));
  for (const id of itemRefs) endReplaced(store, id, item.id, done);
  if (itemRefs.length) item.replaces = [...(item.replaces || []), ...itemRefs];
  const file = store.save(item);
  const enforcedNote = item.enforce ? `; enforced: blocks ${item.enforce.command ? `\`${item.enforce.command}\`` : `edits to \`${item.enforce.path}\``}` : item.failed ? `; stops \`${item.failed}\` once per session, pointing to \`${item.works || 'the fix'}\`` : '';
  store.log(`added \`${item.id}\` (${item.kind}) in ${file}${item.replaces ? `, replacing ${item.replaces.join(', ')}` : ''}${enforcedNote}`);
  markRecorded(dir, item.id);
  const where = item.paths ? `loaded by Claude Code when files matching ${item.paths.join(', ')} are touched`
    : item.on_command || item.on_task ? 'brought up by the plugin at that moment'
      : 'loaded by Claude Code in every session';
  return `Saved \`${item.id}\` in ${file} (${where}).${done.length ? ` Also ${done.join('; ')}.` : ''}${item.enforce || item.failed ? ' It is enforced: matching actions are blocked.' : ''}\nTell the user in one line what you kept and where.`;
}

const lineOf = (ref) => Number(ref.match(/:(\d+)$/)[1]);
const sameFile = (a, b) => a.replace(/:\d+$/, '') === b.replace(/:\d+$/, '');
const byLineDesc = (a, b) => (sameFile(a, b) ? lineOf(b) - lineOf(a) : 0);

function shortTitle(text) {
  const first = String(text).split(/(?<=[.!?])\s|\s[—–-]\s|:\s/)[0].replace(/[.!?:]$/, '').trim();
  if (first.length <= 72) return first;
  return `${first.slice(0, 72).replace(/\s+\S*$/, '')}…`;
}

function dropEmptyLine(dir, r) {
  const abs = join(dir, r.file);
  const lines = readFileSync(abs, 'utf8').split('\n');
  const n = Number(r.line) - 1;
  if (!lines[n]?.replace(/^\s*(?:[-*+]|\d+\.)\s*/, '').trim()) lines.splice(n, 1);
  writeFileSync(abs, lines.join('\n'));
}

function endReplaced(store, id, by, done) {
  const old = store.active().find((i) => i.id === id);
  if (!old) throw new Refusal(`Not saved: there is no active item \`${id}\`. Run nsit list.`);
  store.end(old, `replaced by ${by}`);
  done.push(`ended \`${id}\` (replaced)`);
}

function cmdEnforce(dir, args) {
  const ref = args._[1];
  if (!ref) throw new Refusal('Usage: nsit enforce <id or file:line> (--command "<cmd>" | --path "<glob>")');
  const store = new Store(dir);
  const spec = typeof args.command === 'string' ? { command: args.command } : typeof args.path === 'string' ? { path: args.path } : null;
  if (!spec) throw new Refusal('Say what to block: --command "<the command>" or --path "<glob of files>".');
  refuseSecrets(dir, [args.command, args.path, args.why]);
  spec.since = today();
  const existing = store.active().find((i) => i.id === ref);
  if (existing) {
    existing.enforce = spec;
    existing.breaks = (existing.breaks || 0) + (args.broken ? Number(args.broken) || 1 : 0);
    store.save(existing);
    store.log(`enforced \`${existing.id}\`: blocks ${spec.command ? `\`${spec.command}\`` : `edits to \`${spec.path}\``}${args.why ? ` (${args.why})` : ''}`);
    markRecorded(dir, existing.id);
    return `Enforced \`${existing.id}\`: matching actions are now blocked, with the rule as the reason.`;
  }
  const m = ref.match(/^(.+):(\d+)$/);
  if (!m || !existsSync(join(dir, m[1]))) throw new Refusal(`Not found: \`${ref}\` is neither a kept item nor a file:line. Run nsit list.`);
  const lineText = readFileSync(join(dir, m[1]), 'utf8').split('\n')[Number(m[2]) - 1]?.replace(/^\s*(?:[-*+]|\d+\.)\s+/, '').trim();
  if (!lineText) throw new Refusal(`Not found: ${ref} is empty.`);
  // The rule stays where it is written; this item only holds the check and points back to the line.
  const item = {
    id: store.uniqueId(slugify(`enforce ${lineText}`)),
    kind: 'guard',
    title: `Enforce: ${lineText.slice(0, 70)}`,
    text: `The instruction at ${ref} ("${lineText}") kept being broken, so it is now checked before every matching action.`,
    why: typeof args.why === 'string' ? args.why : 'it was broken again after being written down',
    who: typeof args.who === 'string' ? args.who : 'the user',
    created: today(),
    session: currentSession(dir) || undefined,
    on_command: spec.command ? [spec.command] : undefined,
    on_task: undefined,
    enforce: spec,
    breaks: args.broken ? Number(args.broken) || 1 : undefined,
    status: 'active',
  };
  if (!item.on_command) item.on_command = ['(enforced edits)'];
  const file = store.save(item);
  store.log(`enforced ${ref} ("${lineText}") with \`${item.id}\` in ${file}`);
  markRecorded(dir, item.id);
  return `Enforced ${ref}: matching actions are now blocked (kept in ${file}). The rule itself stays where it is written.`;
}

function cmdEnd(dir, args) {
  const id = args._[1];
  const reason = typeof args.reason === 'string' ? args.reason : null;
  if (!id || !reason) throw new Refusal('Usage: nsit end <id> --reason "<why it no longer applies>"');
  refuseSecrets(dir, [reason]);
  const store = new Store(dir);
  const item = store.active().find((i) => i.id === id);
  if (!item) throw new Refusal(`No active item \`${id}\`. Run nsit list.`);
  const file = store.end(item, reason);
  markRecorded(dir, id);
  return `Ended \`${id}\` (moved to ${file}, no longer loaded): ${reason}.`;
}

function cmdSkip(dir, args) {
  const reason = args._.slice(1).join(' ') || (typeof args.reason === 'string' ? args.reason : '');
  if (!reason) throw new Refusal('Usage: nsit skip "<why there is nothing to keep>"');
  stateFile.update(dir, (state) => {
    const s = stateFile.session(state, stateFile.sessionId(state));
    s.recorded = Date.now();
    s.last_recorded = 'skip';
  });
  return 'Noted: nothing kept for this.';
}

function cmdList(dir) {
  const store = new Store(dir);
  const items = store.active();
  if (!items.length) return 'Nothing kept yet for this project.';
  return items.map((i) => {
    const scope = i.paths?.length ? `files ${i.paths.join(', ')}` : i.on_command ? `when running ${i.on_command.join(', ')}` : i.on_task ? `tasks about ${i.on_task.join(', ')}` : 'everywhere';
    return `${i.id}  [${i.kind}${i.enforce || i.failed ? ', enforced' : ''}${i.until ? `, until ${i.until}` : ''}]  ${scope}\n    ${i.text.replace(/\s+/g, ' ')}\n    why: ${i.why || 'not stated'}; source: ${i.who || 'the user'}, ${i.created}  (${i.file})`;
  }).join('\n');
}

export function runChecks(dir) {
  const store = new Store(dir);
  const report = { ended: [], open: [], stale: [], duplicates: [], secrets: [] };
  for (const item of store.active()) {
    if (!item.until) continue;
    const r = evaluate(dir, item);
    if (r.met === true) {
      store.end(item, `its condition came true: ${r.detail}`);
      report.ended.push({ id: item.id, title: item.title, detail: r.detail });
    } else if (r.met === null) report.open.push({ id: item.id, title: item.title, until: item.until });
  }
  report.stale = findStale(dir);
  const seen = new Map();
  for (const file of instructionFiles(dir)) {
    if (file.rel.startsWith(ENDED_DIR)) continue;
    for (const { line, text } of contentLines(file.abs)) {
      const key = text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      if (key.length < 12 || /^\*\*(why|source|applies to|until|enforced|replaces|ended)/.test(text.replace(/^-\s*/, '').toLowerCase())) continue;
      if (seen.has(key)) report.duplicates.push({ a: seen.get(key), b: `${file.rel}:${line}`, text: text.trim() });
      else seen.set(key, `${file.rel}:${line}`);
    }
    // Every line, headings and code blocks included: a secret is a secret wherever it sits.
    readLines(file.abs).forEach((text, i) => {
      const secrets = findSecrets(text, { projectDir: dir });
      if (secrets.length) report.secrets.push({ ref: `${file.rel}:${i + 1}`, kind: describe(secrets) });
    });
  }
  return report;
}

function cmdCheck(dir) {
  const r = runChecks(dir);
  const out = [];
  for (const e of r.ended) out.push(`ended: ${e.id} (${e.detail})`);
  for (const o of r.open) out.push(`judge: ${o.id} applies "until ${o.until}" — if that is now true, nsit end ${o.id} --reason "..."`);
  for (const s of r.stale) out.push(`stale: ${s.file}:${s.line} ${s.problem}${s.suggestion ? ` (now: \`${s.suggestion}\`)` : ''}`);
  for (const d of r.duplicates) out.push(`duplicate: ${d.a} and ${d.b} say the same thing`);
  for (const s of r.secrets) out.push(`SECRET: ${s.ref} contains ${s.kind}. Remove it now.`);
  return out.length ? out.join('\n') : 'All clean: no ended conditions, stale lines, duplicates or secrets.';
}

export function main(argv, dir = process.env.CLAUDE_PROJECT_DIR || process.cwd()) {
  const args = parseArgs(argv);
  const cmd = args._[0];
  try {
    if (['add', 'learn', 'enforce', 'end', 'skip'].includes(cmd)) refuseSecrets(dir, argv);
    let out;
    switch (cmd) {
      case 'add': out = cmdAdd(dir, args); break;
      case 'learn': out = cmdAdd(dir, args, { learned: true }); break;
      case 'enforce': out = cmdEnforce(dir, args); break;
      case 'end': out = cmdEnd(dir, args); break;
      case 'skip': out = cmdSkip(dir, args); break;
      case 'list': out = cmdList(dir); break;
      case 'check': out = cmdCheck(dir); break;
      default: out = HELP;
    }
    process.stdout.write(`${out}\n`);
    return 0;
  } catch (err) {
    if (err instanceof Refusal) {
      process.stdout.write(`${err.message}\n`);
      return err.code;
    }
    process.stderr.write(`nsit: ${err.stack || err}\n`);
    return 1;
  }
}

export { userName };
