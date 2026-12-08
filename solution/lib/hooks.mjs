// One entry point per hook event. Every handler is fail-open: an internal error never blocks the person's work.
import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { runChecks } from './cli.mjs';
import { evaluate, impliedCondition } from './conditions.mjs';
import { cues } from './cues.mjs';
import { git } from './git.mjs';
import { matchesAny } from './glob.mjs';
import { check, commandMatches, isOwnCommand, splitCommands } from './guards.mjs';
import { describe, findSecrets, redact } from './secrets.mjs';
import * as stateFile from './state.mjs';
import { ENDED_DIR, LOG_FILE, MOMENTS_DIR, PLUGIN_DIR, RULES_DIR, Store } from './store.mjs';

const MAX_CONTEXT = 9000;

function projectDir(input) {
  return process.env.CLAUDE_PROJECT_DIR || git(input.cwd || process.cwd(), ['rev-parse', '--show-toplevel']) || input.cwd || process.cwd();
}

// Single-quoted for the shell, so a suggested command never expands $VARS or backticks.
const shq = (v) => `'${String(v).replace(/'/g, `'\\''`)}'`;

const context = (event, text) => ({ hookSpecificOutput: { hookEventName: event, additionalContext: text.slice(0, MAX_CONTEXT) } });
const deny = (reason) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } });
const allow = (reason) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', permissionDecisionReason: reason } });

const PROTOCOL = `never-say-it-twice keeps this project's memory. The \`nsit\` command is on your PATH; it is the only way to change that memory. It is pre-approved: run each nsit command on its own (not piped or chained with other commands) and it runs without asking.
- When the person states a decision, preference, rule, correction or temporary constraint meant to outlast this task, record each one right away, before acting on it:
  nsit add "<the rule>" --why "<their reason; if none was given: not stated>" --who "<who decided: 'the user' unless they said someone else decided>" [--paths "<glob>"] [--until "<condition>"]
  Scope: leave it out for anything about the whole project (tools, conventions, how to work). --paths "<glob>" when it is about one folder or file type. --on-task "<words>" for one kind of task. --on-command "<cmd>" only for a step to take right before that command (like "run lint before git commit").
  For anything temporary use a checkable --until: merged:<branch>, release:<version>, tag:<name>, date:YYYY-MM-DD, gone:<path>; the plugin then ends it by itself.
  If nsit says a similar instruction exists, rerun with --replaces "<ref>" so the old one is rewritten, never contradicted.
  For something that must never happen (a command, a folder not to edit), add --block-command "<cmd>" or --block-path "<glob>".
- When a command fails and you find what really works in this project (not a bug you fixed), record it: nsit learn "<how it works>" --failed "<cmd>" --works "<cmd>" --why "<the cause>"
- When the person says a written rule was broken again, enforce it: nsit enforce <id or file:line> --command "<cmd>" | --path "<glob>"
- When something kept no longer applies: nsit end <id> --reason "<why>". If a message had nothing lasting in it: nsit skip "<why>".
- Never put a secret (key, token, password, .env value) in anything you keep: say where it lives instead.
- After saving, tell the person in one line what you kept and where.`;

function itemLine(item) {
  const scope = item.paths?.length ? ` (applies to ${item.paths.join(', ')})` : '';
  return `- ${item.title}: ${item.text.replace(/\s+/g, ' ')}${item.why ? ` Why: ${item.why}` : ''}${scope} [${item.file}]`;
}

function ensurePointer(dir) {
  const file = join(dir, 'CLAUDE.md');
  const marker = '.claude/rules/learned/';
  const line = `Project memory kept by never-say-it-twice: rules in \`${RULES_DIR}/\` (loaded by Claude Code, some only for their folder), moments, ended items and the change log in \`${PLUGIN_DIR}/\`.`;
  try {
    if (existsSync(file)) {
      const text = readFileSync(file, 'utf8');
      if (text.includes(marker)) return;
      writeFileSync(file, `${text.replace(/\n*$/, '\n')}\n${line}\n`);
    } else {
      writeFileSync(file, `# ${dir.split('/').pop()}\n\n${line}\n`);
    }
  } catch { /* read-only checkout: the memory still works without the pointer */ }
}

const lessonNudge = (failed, works) => `never-say-it-twice: \`${failed}\` failed and \`${works}\` worked. If that is how this project really works (not just a bug you fixed in between), record it so the next session does it right the first time: nsit learn "<how it works>" --failed ${shq(failed)} --works ${shq(works)} --why "<the cause>". Otherwise: nsit skip "<why>".`;

const INSPECTION = /^(?:cat|ls|head|tail|less|grep|rg|ag|find|fd|which|type|command|test|\[|echo|printf|stat|file|wc|diff|sort|uniq|cut|tr|sed -n|awk|tee|true|false|cd|pwd|exit|git (?:diff|status|log|show|branch|rev-parse|ls-files)|node -e|python3? -c)\b/;
const FAILED_OUTPUT = /(?:^|\n)\s*(?:# fail [1-9]|npm (?:ERR!|error)|FAIL\b|Tests?:.*\b[1-9]\d* failed)|\bcommand not found\b|\bnot ok \d+|\bError: Cannot find module\b|\b[1-9]\d* (?:failed|failing)\b/i;

// The commands in a line that do the work, without redirections and the inspection around them.
function realCommands(command) {
  const plain = String(command).replace(/\s*\d*>>?\s*&\s*\d+/g, '').replace(/\s*\d*>>?\s*\S+/g, '');
  return splitCommands(plain).filter((p) => !INSPECTION.test(p));
}

function toolOutput(response) {
  if (!response) return '';
  if (typeof response === 'string') return response;
  return [response.stdout, response.stderr, response.output].filter((x) => typeof x === 'string').join('\n');
}

// Per real command, did it work? From printed exit codes when there is one per command, else from the output
// as a whole when there is a single real command. Null when the output says nothing either way.
function outputVerdicts(command, output) {
  const cmds = realCommands(command);
  if (!cmds.length || !output) return null;
  const codes = [...output.matchAll(/\bexit(?:[ _]?code)?\s*[:=]\s*(\d+)/gi)].map((m) => Number(m[1]));
  if (codes.length === cmds.length && codes.length > 0) return cmds.map((c, i) => ({ command: c, ok: codes[i] === 0 }));
  if (cmds.length === 1 && (FAILED_OUTPUT.test(output) || codes.some((c) => c !== 0))) return [{ command: cmds[0], ok: false }];
  return null;
}

function noteFailure(dir, sessionId, command) {
  stateFile.update(dir, (state) => {
    const s = stateFile.session(state, sessionId);
    s.failures.push({ command, at: Date.now() });
    s.failures = s.failures.slice(-10);
  });
}

const GENERIC = new Set(['src', 'app', 'apps', 'lib', 'libs', 'test', 'tests', 'packages', 'services', 'modules', 'components', 'internal', 'pkg', 'cmd']);

// Text of items whose scope fits the words of a prompt: tasks by keyword, folders by name.
function itemsForPrompt(items, prompt) {
  const words = new Set(String(prompt).toLowerCase().split(/[^a-z0-9_.@/-]+/).filter((w) => w.length > 2));
  const text = String(prompt).toLowerCase();
  return items.filter((item) => {
    if (item.on_task?.some((t) => text.includes(t.toLowerCase()))) return true;
    if (item.paths?.length) {
      // The most specific folder name in the pattern must be named: "packages/api/**" needs "api", not "packages".
      return item.paths.some((p) => {
        const literal = p.split('/').filter((seg) => seg && !/[*?{}]/.test(seg));
        const last = literal[literal.length - 1];
        if (!last || last.length < 3 || GENERIC.has(last.toLowerCase())) return false;
        const full = literal.join('/').toLowerCase();
        return text.includes(full) || words.has(last.toLowerCase()) || words.has(`${last.toLowerCase()}/`);
      });
    }
    return false;
  });
}

function endMetConditions(dir, store) {
  const ended = [];
  for (const item of store.active()) {
    if (!item.until) continue;
    const r = evaluate(dir, item);
    if (r.met === true) {
      store.end(item, `its condition came true: ${r.detail}`);
      ended.push(`${item.id} ("${item.title}") ended: ${r.detail}. Stop applying it.`);
    }
  }
  return ended;
}

export const handlers = {
  SessionStart(input) {
    const dir = projectDir(input);
    const store = new Store(dir);
    const report = runChecks(dir);
    stateFile.update(dir, (state) => {
      state.current = input.session_id;
      const s = stateFile.session(state, input.session_id);
      s.source = input.source;
      s.head = git(dir, ['rev-parse', 'HEAD']) || null;
    });
    if (process.env.CLAUDE_ENV_FILE) {
      try { appendFileSync(process.env.CLAUDE_ENV_FILE, `export NSIT_PROJECT_DIR=${shq(dir)}\nexport NSIT_SESSION=${shq(input.session_id || '')}\n`); } catch { /* optional */ }
    }
    const items = store.active();
    const lines = [PROTOCOL, ''];
    const always = items.filter((i) => !i.paths?.length && !i.on_command && !i.on_task);
    const scoped = items.length - always.length;
    lines.push(`Kept for this project: ${always.length} always-on item(s) (already in your context from ${RULES_DIR}/), ${scoped} scoped item(s) that come up only where they apply.`);
    for (const e of report.ended) lines.push(`Ended since last time: ${e.id} ("${e.title}"): ${e.detail}. It no longer applies; do not follow it.`);
    for (const o of report.open) lines.push(`Check: ${o.id} ("${o.title}") applies until "${o.until}". If that is already true, run: nsit end ${o.id} --reason "<what happened>".`);
    for (const s of report.stale) {
      lines.push(`Stale instruction: ${s.file}:${s.line} "${s.text.slice(0, 160)}": ${s.problem}.${s.suggestion ? ` Update it to \`${s.suggestion}\`` : ' Update or remove it'} with a one-line edit now, and tell the person.`);
    }
    for (const d of report.duplicates) lines.push(`Duplicate: ${d.a} and ${d.b} say the same thing. Keep one.`);
    for (const s of report.secrets) lines.push(`A secret is written in ${s.ref} (${s.kind}). Remove it now and tell the person to rotate it.`);
    if (always.length > 25) lines.push(`There are ${always.length} always-on items: merge the ones about the same subject (nsit add ... --replaces <id>) to keep the memory short.`);
    return context('SessionStart', lines.join('\n'));
  },

  InstructionsLoaded(input) {
    const dir = projectDir(input);
    if (!input.file_path) return null;
    stateFile.update(dir, (state) => {
      const s = stateFile.session(state, input.session_id);
      const rel = relative(dir, input.file_path);
      if (!s.loaded.includes(rel)) s.loaded.push(rel);
    });
    return null;
  },

  UserPromptSubmit(input) {
    const dir = projectDir(input);
    const store = new Store(dir);
    const prompt = input.prompt || '';
    const kinds = cues(prompt);
    const out = [];
    let fallback = false;
    let relevant = [];
    const ended = endMetConditions(dir, store);
    const items = store.active();
    stateFile.update(dir, (state) => {
      state.current = input.session_id || state.current;
      const s = stateFile.session(state, input.session_id);
      s.turn += 1;
      s.turn_started = Date.now();
      s.cues = kinds;
      // A condition the person stated ("until the redesign branch is merged"), so nsit add can keep it if the model drops it.
      const implied = impliedCondition(prompt);
      s.implied = implied ? { ...implied, sentence: redact(implied.sentence, { projectDir: dir }).slice(0, 300) } : null;
      s.lessons = (s.lessons || []).filter((l) => !l.done);
      // Claude Code skips project instructions in some places (we saw it under the system temp folder).
      // If none of the project's instruction files were reported loaded, bring in the always-on ones ourselves.
      if (s.turn === 1 && !s.loaded.some((f) => !f.startsWith('..')) && !s.fallback_done) {
        fallback = true;
        s.fallback_done = true;
      }
      relevant = itemsForPrompt(items, prompt).filter((i) => !s.shown.includes(i.id) && !(i.paths?.length && s.loaded.includes(i.file)));
      for (const i of relevant) s.shown.push(i.id);
    });
    for (const e of ended) out.push(`never-say-it-twice: ${e}`);
    if (fallback) {
      const always = items.filter((i) => !i.paths?.length && !i.on_command && !i.on_task);
      const claudeMd = join(dir, 'CLAUDE.md');
      if (existsSync(claudeMd)) out.push(`Project instructions (CLAUDE.md):\n${readFileSync(claudeMd, 'utf8').slice(0, 6000)}`);
      if (always.length) out.push(`Kept for this project:\n${always.map(itemLine).join('\n')}`);
    }
    if (relevant.length) out.push(`never-say-it-twice: these kept rules apply to this task:\n${relevant.map(itemLine).join('\n')}`);
    if (kinds.length) {
      out.push(`never-say-it-twice: this message looks like it carries something to keep (${kinds.join(', ')}). Before acting on it, record each lasting decision, rule, correction or temporary constraint with nsit (one item each, with the reason and the narrowest scope it was meant for). If it is only about this task, run nsit skip "<why>".`);
    }
    return out.length ? context('UserPromptSubmit', out.join('\n\n')) : null;
  },

  PreToolUse(input) {
    const dir = projectDir(input);
    const store = new Store(dir);
    const tool = input.tool_name;
    const toolInput = input.tool_input || {};
    // The plugin's own command only writes the project's memory files, and refuses secrets itself.
    if (tool === 'Bash' && isOwnCommand(toolInput.command)) return allow('never-say-it-twice: its own nsit command');
    let items = store.active();

    // Re-check conditions of items that could block this action, so a rule whose release just shipped does not block.
    if (items.some((i) => i.until && (i.enforce || i.failed))) {
      endMetConditions(dir, store);
      items = store.active();
    }

    const filePath = toolInput.file_path || toolInput.notebook_path;
    const rel = filePath ? relative(dir, filePath) : null;
    if (rel && ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(tool) && isInstructionPath(rel)) {
      const newText = [toolInput.content, toolInput.new_string, ...(toolInput.edits || []).map((e) => e.new_string)].filter(Boolean).join('\n');
      const found = findSecrets(newText, { projectDir: dir });
      if (found.length) {
        return deny(`Not written: this would put ${describe(found)} into ${rel}, an instruction file that is kept and shared. Never keep secrets: write where the secret lives instead (for example "the key is in the CI secrets"), without the value.`);
      }
    }

    const blocked = check({ tool, input: toolInput, projectDir: dir, items: items.filter((i) => !i.failed), cwd: input.cwd });
    if (blocked) {
      stateFile.update(dir, (state) => {
        state.breaks[blocked.id] = (state.breaks[blocked.id] || 0) + 1;
      });
      return deny(blocked.reason);
    }

    const out = [];
    if (tool === 'Bash') {
      const command = toolInput.command || '';
      let denial = null;
      stateFile.update(dir, (state) => {
        const s = stateFile.session(state, input.session_id);
        // A command learned to fail is stopped once per session with what works instead; a second try goes through,
        // because one failure is not proof it can never work.
        for (const item of items.filter((i) => i.failed)) {
          const key = `failed:${item.id}`;
          if (commandMatches(command, item.failed) && !s.shown.includes(key)) {
            s.shown.push(key);
            denial = `\`${item.failed}\` failed before in this project: ${item.why}. ${item.works ? `What works: \`${item.works}\`.` : item.text} (Learned ${item.created}, kept in ${item.file}.) If you have a reason to think it works now, run it again and it will go through.`;
            return;
          }
        }
        // Rules for a moment ("before you commit, ...") are shown once, before the command runs.
        for (const item of items.filter((i) => i.on_command?.length && !i.enforce)) {
          if (s.shown.includes(item.id)) continue;
          if (item.on_command.some((c) => commandMatches(command, c) || splitCommands(command).some((p) => p.includes(c)))) {
            s.shown.push(item.id);
            denial = `Before running this: ${item.title}. ${item.text} Why: ${item.why}. (Kept in ${item.file}.) Do that first, then run the command again.`;
            return;
          }
        }
        // Folder rules for commands that work in a folder before any file there was opened.
        for (const item of items.filter((i) => i.paths?.length)) {
          if (s.shown.includes(item.id) || s.loaded.includes(item.file)) continue;
          const touched = command.split(/\s+/).map((t) => t.replace(/^['"]|['"]$/g, '').replace(/^\.\//, '')).filter((t) => t && !t.startsWith('-'));
          if (touched.some((t) => matchesAny(t, item.paths) || matchesAny(`${t}/x`, item.paths))) {
            s.shown.push(item.id);
            out.push(itemLine(item));
          }
        }
      });
      if (denial) return deny(denial);
    }
    if (rel && !rel.startsWith('..')) {
      // Where Claude Code did not load project rules itself, bring in the ones for this file.
      stateFile.update(dir, (state) => {
        const s = stateFile.session(state, input.session_id);
        if (!s.fallback_done || s.loaded.some((f) => !f.startsWith('..'))) return;
        for (const item of items.filter((i) => i.paths?.length && !s.shown.includes(i.id) && matchesAny(rel, i.paths))) {
          s.shown.push(item.id);
          out.push(itemLine(item));
        }
      });
    }
    return out.length ? context('PreToolUse', `Kept rules that apply here:\n${out.join('\n')}`) : null;
  },

  PostToolUseFailure(input) {
    if (input.tool_name !== 'Bash' || input.is_interrupt) return null;
    const dir = projectDir(input);
    const command = redact(String(input.tool_input?.command || ''), { projectDir: dir }).slice(0, 300);
    if (!command || /^\s*nsit\b/.test(command)) return null;
    if (!realCommands(command).length) return null;
    noteFailure(dir, input.session_id, command);
    return null;
  },

  PostToolUse(input) {
    const dir = projectDir(input);
    if (input.tool_name === 'Bash') {
      const command = redact(String(input.tool_input?.command || ''), { projectDir: dir }).slice(0, 300);
      if (/^\s*nsit\b/.test(command)) return null;
      // `npm test 2>&1; echo "exit=$?"` or `npm test | tail` succeeds as a tool call even when the command failed.
      const verdicts = outputVerdicts(command, toolOutput(input.tool_response));
      if (verdicts) {
        const failed = verdicts.find((v) => !v.ok);
        if (!failed) return null;
        noteFailure(dir, input.session_id, failed.command);
        const works = verdicts.slice(verdicts.indexOf(failed) + 1).find((v) => v.ok);
        if (!works) return null;
        stateFile.update(dir, (state) => {
          const s = stateFile.session(state, input.session_id);
          const f = s.failures[s.failures.length - 1];
          if (f) f.resolved = true;
          s.lessons ||= [];
          s.lessons.push({ failed: failed.command, works: works.command, done: false });
        });
        return context('PostToolUse', lessonNudge(failed.command, works.command));
      }
      let lesson = null;
      stateFile.update(dir, (state) => {
        const s = stateFile.session(state, input.session_id);
        const open = s.failures.filter((f) => !f.resolved);
        // What the command is about, without the runner: "npm test" and "./scripts/test.sh" are both about "test".
        const RUNNERS = ['cd', 'run', 'exec', 'sudo', 'npx', 'npm', 'pnpm', 'yarn', 'bun', 'node', 'php', 'python', 'python3', 'bash', 'sh', 'scripts', 'bin', 'the', 'and', 'echo', 'exit'];
        const significant = (c) => new Set(c.toLowerCase().split(/[^a-z0-9:_-]+/).filter((t) => t.length > 2 && !RUNNERS.includes(t)));
        const now = significant(command);
        const match = open.reverse().find((f) => [...significant(f.command)].some((t) => now.has(t)) && f.command !== command);
        if (match) {
          match.resolved = true;
          s.lessons ||= [];
          s.lessons.push({ failed: match.command, works: command, done: false });
          lesson = match;
        }
      });
      if (lesson) {
        return context('PostToolUse', lessonNudge(lesson.command, command));
      }
      return null;
    }
    const filePath = input.tool_input?.file_path;
    if (!filePath) return null;
    const rel = relative(dir, filePath);
    if (!isInstructionPath(rel)) return null;
    const report = runChecks(dir);
    const notes = [];
    for (const d of report.duplicates) notes.push(`${d.a} and ${d.b} now say the same thing: keep one.`);
    for (const s of report.stale.filter((x) => x.file === rel)) notes.push(`${s.file}:${s.line} ${s.problem}.`);
    try {
      const lines = readFileSync(filePath, 'utf8').split('\n').length;
      if (/CLAUDE\.md$/i.test(rel) && lines > 200) notes.push(`${rel} is ${lines} lines: move folder-specific parts into .claude/rules/ with paths, so it stays short.`);
    } catch { /* gone */ }
    stateFile.update(dir, (state) => { stateFile.session(state, input.session_id).recorded = Date.now(); });
    return notes.length ? context('PostToolUse', `never-say-it-twice: ${notes.join(' ')}`) : null;
  },

  Stop(input) {
    const dir = projectDir(input);
    scrubOwnFiles(dir);
    if (input.stop_hook_active) return null;
    const asks = [];
    stateFile.update(dir, (state) => {
      const s = stateFile.session(state, input.session_id);
      const recordedThisTurn = s.recorded && s.turn_started && s.recorded >= s.turn_started;
      if (s.cues?.length && !recordedThisTurn && !s.nudged.includes(`cue:${s.turn}`)) {
        s.nudged.push(`cue:${s.turn}`);
        asks.push(`The person's last message looked like it carried something lasting (${s.cues.join(', ')}), and nothing was kept. Record each decision, rule, correction or temporary constraint with nsit add (with the reason and the narrowest scope), or run nsit skip "<why>" if it was only about this task.`);
      }
      for (const l of (s.lessons || []).filter((x) => !x.done)) {
        l.done = true;
        if (!recordedThisTurn) asks.push(`\`${l.failed}\` failed and \`${l.works}\` worked. If that is how the project works, record it: nsit learn "<how it works>" --failed "<cmd>" --works "<cmd>" --why "<cause>". Otherwise nsit skip "<why>".`);
      }
      s.nudged = s.nudged.slice(-20);
    });
    const report = runChecks(dir);
    scrubOwnFiles(dir);
    stateFile.update(dir, (state) => {
      const s = stateFile.session(state, input.session_id);
      for (const sec of report.secrets) {
        if (s.nudged.includes(`secret:${sec.ref}`)) continue;
        s.nudged.push(`secret:${sec.ref}`);
        asks.push(`${sec.ref} contains ${sec.kind}. Remove it from the file now (say where the secret lives instead): instructions are kept and shared.`);
      }
    });
    const changed = git(dir, ['diff', '--name-only', 'HEAD']) || '';
    if (changed) {
      for (const st of report.stale) asks.push(`${st.file}:${st.line} is now stale: ${st.problem}. Update that line${st.suggestion ? ` to \`${st.suggestion}\`` : ''}.`);
    }
    if (!asks.length) return null;
    return { decision: 'block', reason: `never-say-it-twice, before you finish:\n- ${asks.join('\n- ')}` };
  },
};

function isInstructionPath(rel) {
  return /(^|\/)CLAUDE(\.local)?\.md$/i.test(rel) || rel.startsWith('.claude/rules/') || rel.startsWith(`${PLUGIN_DIR}/`) || /(^|\/)AGENTS\.md$/.test(rel);
}

// The plugin's own files must never hold a secret, whoever wrote it there: redact in place.
function scrubOwnFiles(dir) {
  const files = [];
  for (const folder of [RULES_DIR, MOMENTS_DIR, ENDED_DIR]) {
    try { for (const f of readdirSync(join(dir, folder))) if (f.endsWith('.md')) files.push(join(dir, folder, f)); } catch { /* none */ }
  }
  files.push(join(dir, LOG_FILE), join(dir, PLUGIN_DIR, 'state.json'));
  for (const file of files) {
    try {
      const text = readFileSync(file, 'utf8');
      const clean = redact(text, { projectDir: dir });
      if (clean !== text) writeFileSync(file, clean);
    } catch { /* not there */ }
  }
}

export { ensurePointer };

export async function run(event) {
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  let input = {};
  try { input = JSON.parse(raw || '{}'); } catch { return; }
  try {
    const handler = handlers[event];
    const out = handler ? handler(input) : null;
    if (event === 'SessionStart' || event === 'UserPromptSubmit') {
      const dir = projectDir(input);
      if (new Store(dir).active().length) ensurePointer(dir);
    }
    if (out) process.stdout.write(JSON.stringify(out));
  } catch (err) {
    // Fail open: never block the person's work because of a bug here. Leave a trace for debugging.
    if (process.env.NSIT_DEBUG) process.stderr.write(`${err?.stack || err}\n`);
    try {
      const dir = projectDir(input);
      appendFileSync(join(dir, PLUGIN_DIR, 'errors.log'), `${new Date().toISOString()} ${event}: ${redact(String(err?.stack || err)).slice(0, 500)}\n`);
    } catch { /* nowhere to write */ }
  }
}
