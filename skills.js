/* Skills that live in the browser: the user's own procedures (e.g. "ask Copilot and read
   the answer back"), kept in chrome.storage.local so they travel with this browser and
   work for paired-token users, who have no file tools on the Hermes host.

   Only the index (name + description) is announced to Hermes (hello.skills /
   skills.update); Hermes loads a body with skill_view when a task matches, and saves
   one with skill_save. Saving and deleting always ask the user (no grants, no reviewer).

   Loaded by panel.html (after browser-tools.js, which it extends) and options.html. */

const SKILL_NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const SKILL_LIMITS = { count: 64, description: 200, body: 50000 };

const skillStore = {
  async all() {
    const { skills = {} } = await chrome.storage.local.get('skills');
    return skills && typeof skills === 'object' ? skills : {};
  },

  async list() {
    return Object.values(await this.all()).sort((a, b) => a.name.localeCompare(b.name));
  },

  /** [{name, description}] for hello.skills / skills.update. */
  async index() {
    return (await this.list()).map(s => ({ name: s.name, description: s.description || '' }));
  },

  async get(name) { return (await this.all())[name] || null; },

  /** Validates, then saves (create or replace). Returns the stored skill. */
  async save({ name, description = '', body }) {
    name = String(name || '').trim();
    if (!SKILL_NAME_RE.test(name)) throw new Error('Skill names use a-z, 0-9 and -, at most 64 characters, e.g. "copilot-chat"');
    description = String(description).replace(/\s+/g, ' ').trim();
    if (description.length > SKILL_LIMITS.description) throw new Error(`Description: at most ${SKILL_LIMITS.description} characters`);
    body = String(body || '');
    if (!body.trim()) throw new Error('The skill body is empty');
    if (body.length > SKILL_LIMITS.body) throw new Error(`Body: at most ${SKILL_LIMITS.body} characters`);
    const skills = await this.all();
    if (!skills[name] && Object.keys(skills).length >= SKILL_LIMITS.count) throw new Error(`At most ${SKILL_LIMITS.count} skills`);
    const now = new Date().toISOString();
    skills[name] = { name, description, body, created: skills[name]?.created || now, updated: now };
    await chrome.storage.local.set({ skills });
    return skills[name];
  },

  async remove(name) {
    const skills = await this.all();
    if (!skills[name]) return false;
    delete skills[name];
    await chrome.storage.local.set({ skills });
    return true;
  },

  /** SKILL.md text (Hermes's format: YAML front matter, then the body). */
  toMarkdown(s) {
    const q = v => /^[\w .,()'/-]*$/.test(v) ? v : JSON.stringify(v);
    return `---\nname: ${s.name}\ndescription: ${q(s.description || '')}\n---\n\n${s.body.replace(/^\n+/, '')}`;
  },

  /** Parse SKILL.md text into {name, description, body}; front matter is optional. */
  parseMarkdown(text, fallbackName = '') {
    const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
    const meta = {};
    if (m) {
      for (const line of m[1].split(/\r?\n/)) {
        const kv = /^([A-Za-z_]+):\s*(.*)$/.exec(line);
        if (!kv) continue;
        let v = kv[2].trim();
        if (/^".*"$/.test(v)) { try { v = JSON.parse(v); } catch {} }
        else if (/^'.*'$/.test(v)) v = v.slice(1, -1).replace(/''/g, "'");
        meta[kv[1]] = v;
      }
    }
    const name = String(meta.name || fallbackName).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64);
    return { name, description: meta.description || '', body: (m ? m[2] : text).replace(/^\n+/, '') };
  },
};

// Tools offered to Hermes (panel only: browser-tools.js defines the tables).
if (typeof BROWSER_TOOLS !== 'undefined') {
  const SKILL_TOOLS = [
    { name: 'skill_view', policy: 'auto', max_result_chars: 60000,
      description: "Load one of the user's browser-stored skills (listed under this client) before following it.",
      parameters: { type: 'object', additionalProperties: false, required: ['name'], properties: {
        name: { type: 'string' } } } },
    { name: 'skill_save', policy: 'confirm', timeout_s: 300,
      description: 'Create or replace a skill stored in this browser (the user approves). Body: markdown steps.',
      parameters: { type: 'object', additionalProperties: false, required: ['name', 'description', 'body'], properties: {
        name: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,63}$', description: 'e.g. copilot-chat' },
        description: { type: 'string', maxLength: 200, description: "One line: 'Use when …'" },
        body: { type: 'string', maxLength: 50000, description: 'Markdown: when to use, steps, pitfalls' } } } },
    { name: 'skill_delete', policy: 'confirm', timeout_s: 180,
      description: 'Delete a skill stored in this browser (the user approves).',
      parameters: { type: 'object', additionalProperties: false, required: ['name'], properties: {
        name: { type: 'string' } } } },
  ];
  BROWSER_TOOLS.push(...SKILL_TOOLS);
  for (const t of SKILL_TOOLS) BROWSER_TOOL_POLICY[t.name] = t.policy;
  Object.assign(TOOL_CLASS, { skill_save: 'skills', skill_delete: 'skills' });
  CLASS_LABEL.skills = 'changing skills';
  NO_GRANT_CLASSES.add('skills');
  Object.assign(TOOL_VERB, { skill_save: 'save a skill', skill_delete: 'delete a skill' });

  Object.assign(BROWSER_HANDLERS, {
    async skill_view({ name }) {
      const s = await skillStore.get(name);
      if (!s) {
        const names = (await skillStore.list()).map(x => x.name);
        throw new Error(`No skill named "${name}". Skills here: ${names.join(', ') || 'none yet'}`);
      }
      return skillStore.toMarkdown(s);
    },
    async skill_save(args) {
      const existed = !!(await skillStore.get(String(args.name || '').trim()));
      const s = await skillStore.save(args);
      return { saved: s.name, replaced: existed, chars: s.body.length };
    },
    async skill_delete({ name }) {
      if (!(await skillStore.remove(name))) throw new Error(`No skill named "${name}"`);
      return { deleted: name };
    },
  });
}

/** Approval-card text for the skill tools (panel cardText). */
function skillCardText(m) {
  const a = m.args || {};
  if (m.tool === 'skill_delete') return `delete skill "${a.name}"`;
  if (m.tool === 'skill_save') {
    const body = String(a.body || '');
    return `${a.name} — ${a.description || ''}\n\n${body.length > 4000 ? body.slice(0, 4000) + '\n…' : body}`;
  }
  return null;
}
