// What the plugin keeps, as plain files in the project.
//
//   .claude/rules/learned/<id>.md            loaded by Claude Code itself: at start, or when a file in `paths` is touched
//   .claude/never-say-it-twice/moments/<id>.md   brought up by the plugin when a matching command or task comes up
//   .claude/never-say-it-twice/ended/<id>.md     items whose condition came true or that were replaced (not loaded)
//   .claude/never-say-it-twice/log.md            one line per change: added, replaced, ended, enforced
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describeCondition } from './conditions.mjs';
import { redact } from './secrets.mjs';

export const PLUGIN_DIR = '.claude/never-say-it-twice';
export const RULES_DIR = '.claude/rules/learned';
export const MOMENTS_DIR = `${PLUGIN_DIR}/moments`;
export const ENDED_DIR = `${PLUGIN_DIR}/ended`;
export const LOG_FILE = `${PLUGIN_DIR}/log.md`;

export function slugify(text) {
  return String(text || 'item').toLowerCase().replace(/`/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'item';
}

export function today() {
  return new Date().toISOString().slice(0, 10);
}

function describeScope(item) {
  const parts = [];
  if (item.paths?.length) parts.push(`files matching ${item.paths.map((p) => `\`${p}\``).join(', ')}`);
  if (item.on_command?.length) parts.push(`when running ${item.on_command.map((c) => `\`${c}\``).join(' or ')}`);
  if (item.on_task?.length) parts.push(`when the task is about ${item.on_task.map((t) => `"${t}"`).join(', ')}`);
  return parts.length ? `${parts.join('; ')} only` : 'everywhere in this project';
}

function describeEnforce(item) {
  const e = item.enforce;
  if (!e) return null;
  const what = e.command ? `running commands matching \`${e.command}\`` : `${e.tool || 'Edit/Write'} on \`${e.path}\`${e.content ? ` when the new text matches \`${e.content}\`` : ''}`;
  return `blocks ${what} (since ${e.since || item.created}${item.breaks ? `, after it was broken ${item.breaks} time${item.breaks > 1 ? 's' : ''}` : ''})`;
}

export function render(item) {
  const front = ['---'];
  if (item.paths?.length) {
    front.push('paths:');
    for (const p of item.paths) front.push(`  - ${JSON.stringify(p)}`);
  }
  const meta = { ...item };
  for (const k of ['title', 'text', 'why', 'who', 'quote', 'paths', 'file', 'location']) delete meta[k];
  front.push(`nsit: ${JSON.stringify(meta)}`, '---');

  const source = [item.who || 'the user', item.created, item.session ? `session ${item.session.slice(0, 8)}` : null].filter(Boolean).join(', ');
  const lines = [
    `# ${item.title}`, '',
    ...(item.text.replace(/[.!?]$/, '') === item.title.replace(/…$/, '') ? [] : [item.text, '']),
    `- **Why:** ${item.why || 'not given'}`,
    `- **Source:** ${source}${item.quote ? `: "${item.quote}"` : ''}`,
    `- **Applies to:** ${describeScope(item)}`,
  ];
  if (item.until) lines.push(`- **Until:** ${describeCondition(item.until).replace(/^until /, '')}${item.until_text ? ` ("${item.until_text}")` : ''}; checked by the plugin, which ends this item when it comes true`);
  const enforced = describeEnforce(item);
  if (enforced) lines.push(`- **Enforced:** ${enforced}`);
  if (item.replaces?.length) lines.push(`- **Replaces:** ${item.replaces.join('; ')}`);
  if (item.status === 'ended') lines.push(`- **Ended:** ${item.ended} — ${item.ended_reason}`);
  return `${front.join('\n')}\n${lines.join('\n')}\n`;
}

export function parse(text, file) {
  const lines = text.split('\n');
  const item = { paths: [] };
  let i = 0;
  if (lines[0] === '---') {
    for (i = 1; i < lines.length && lines[i] !== '---'; i++) {
      const meta = lines[i].match(/^nsit:\s*(\{.*\})\s*$/);
      if (meta) { try { Object.assign(item, JSON.parse(meta[1])); } catch { /* hand-edited: keep what we can */ } continue; }
      const p = lines[i].match(/^\s+-\s+(.+)$/);
      if (p) item.paths.push(p[1].replace(/^["']|["']$/g, ''));
    }
    i++;
  }
  const body = lines.slice(i);
  const title = body.find((l) => l.startsWith('# '));
  item.title = title ? title.slice(2).trim() : item.id;
  const field = (name) => body.find((l) => l.startsWith(`- **${name}:**`))?.replace(`- **${name}:** `, '').trim();
  const start = body.indexOf(title) + 1;
  const end = body.findIndex((l) => l.startsWith('- **'));
  item.text = body.slice(start, end === -1 ? undefined : end).join('\n').trim() || item.title;
  item.why = field('Why');
  const source = field('Source') || '';
  const quote = source.match(/: "(.*)"$/);
  item.quote = quote ? quote[1] : undefined;
  item.who = item.who || source.split(',')[0];
  item.file = file;
  return item;
}

export class Store {
  constructor(projectDir) {
    this.dir = projectDir;
  }

  path(...parts) {
    return join(this.dir, ...parts);
  }

  folderFor(item) {
    if (item.status === 'ended') return ENDED_DIR;
    if (!item.paths?.length && (item.on_command?.length || item.on_task?.length)) return MOMENTS_DIR;
    return RULES_DIR;
  }

  read(folder) {
    const abs = this.path(folder);
    if (!existsSync(abs)) return [];
    return readdirSync(abs)
      .filter((f) => f.endsWith('.md'))
      .map((f) => parse(readFileSync(join(abs, f), 'utf8'), relative(this.dir, join(abs, f))));
  }

  active() {
    return [...this.read(RULES_DIR), ...this.read(MOMENTS_DIR)].filter((i) => i.status !== 'ended');
  }

  ended() {
    return this.read(ENDED_DIR);
  }

  get(id) {
    return this.active().find((i) => i.id === id) || this.ended().find((i) => i.id === id);
  }

  uniqueId(base) {
    const taken = new Set([...this.active(), ...this.ended()].map((i) => i.id));
    let id = base;
    for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
    return id;
  }

  save(item) {
    const folder = this.folderFor(item);
    mkdirSync(this.path(folder), { recursive: true });
    const file = join(folder, `${item.id}.md`);
    for (const other of [RULES_DIR, MOMENTS_DIR, ENDED_DIR]) {
      const old = this.path(other, `${item.id}.md`);
      if (other !== folder && existsSync(old)) unlinkSync(old);
    }
    // Last line of defence: whatever reached this point, no secret is written to disk.
    writeFileSync(this.path(file), redact(render(item), { projectDir: this.dir }));
    item.file = file;
    return file;
  }

  end(item, reason) {
    item.status = 'ended';
    item.ended = today();
    item.ended_reason = reason;
    const file = this.save(item);
    this.log(`ended \`${item.id}\`: ${reason}`);
    return file;
  }

  log(message) {
    mkdirSync(this.path(PLUGIN_DIR), { recursive: true });
    const file = this.path(LOG_FILE);
    if (!existsSync(file)) {
      writeFileSync(file, '# Project memory log\n\nEvery change never-say-it-twice made to this project\'s instructions, newest last.\n\n');
    }
    appendFileSync(file, `- ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC: ${redact(String(message), { projectDir: this.dir }).replace(/\n/g, ' ')}\n`);
  }
}
