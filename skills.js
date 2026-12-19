/* Skills that live in the browser: the user's own procedures (e.g. "ask Copilot and read
   the answer back"), kept in chrome.storage.local so they travel with this browser and
   work for paired-token users, who have no file tools on the Hermes host.

   Only the index (name + description) is announced to Hermes (hello.skills /
   skills.update); Hermes loads a body with skill_view when a task matches, and saves
   one with skill_save. Saving and deleting always ask the user (no grants, no reviewer).

   Loaded by panel.html (after browser-tools.js, which it extends) and options.html. */

const SKILL_NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const SKILL_LIMITS = { count: 64, description: 200, body: 50000, tools: 8, sites: 10, code: 20000, allTools: 40 };
const SKILL_TOOL_NAME_RE = /^[a-z][a-z0-9_]{0,30}$/;
const SITE_RE = /^(?=.{1,253}$)([a-z0-9-]+\.)+[a-z]{2,63}$/;

/** Proposal 28: a skill may ship tools whose code runs in a tab on one of its sites.
    Validated here; approved once by the user on the skill_save card. */
function checkSkillTools(name, tools, sites) {
  tools = tools == null ? [] : tools;
  sites = sites == null ? [] : sites;
  if (!Array.isArray(tools) || !Array.isArray(sites)) throw new Error('tools and sites must be lists');
  if (tools.length > SKILL_LIMITS.tools) throw new Error(`At most ${SKILL_LIMITS.tools} tools per skill`);
  sites = [...new Set(sites.map(s => String(s).trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '')))];
  if (sites.length > SKILL_LIMITS.sites) throw new Error(`At most ${SKILL_LIMITS.sites} sites`);
  for (const s of sites) if (!SITE_RE.test(s)) throw new Error(`Not a host name: ${s}`);
  if (tools.length && !sites.length) throw new Error('A skill with tools must list the sites they run on (e.g. copilot.com)');
  const seen = new Set();
  const clean = tools.map(t => {
    if (!t || typeof t !== 'object') throw new Error('Each tool is an object {name, description, parameters?, code}');
    const tname = String(t.name || '');
    if (!SKILL_TOOL_NAME_RE.test(tname)) throw new Error(`Tool names use a-z, 0-9 and _, at most 31 characters: ${tname}`);
    if (seen.has(tname)) throw new Error(`Duplicate tool ${tname}`);
    seen.add(tname);
    if ((name + '.' + tname).length > 64) throw new Error(`${name}.${tname} is longer than 64 characters`);
    const code = String(t.code || '').replace(/\s+$/, '');  // trailing whitespace would not survive export
    if (!code.trim()) throw new Error(`Tool ${tname} has no code`);
    if (code.length > SKILL_LIMITS.code) throw new Error(`Tool ${tname}: code at most ${SKILL_LIMITS.code} characters`);
    const params = t.parameters == null ? { type: 'object', properties: {} } : t.parameters;
    if (typeof params !== 'object' || params.type !== 'object' || (params.properties && typeof params.properties !== 'object'))
      throw new Error(`Tool ${tname}: parameters must be a JSON Schema object ({type: "object", properties: {...}})`);
    if (JSON.stringify(params).length > 8000 || /"patternProperties"|"\$ref"/.test(JSON.stringify(params)))
      throw new Error(`Tool ${tname}: parameters too large or use $ref/patternProperties`);
    const timeout = Number.isInteger(t.timeout_s) ? Math.min(Math.max(t.timeout_s, 5), 300) : 120;
    return { name: tname, description: String(t.description || '').replace(/\s+/g, ' ').trim().slice(0, 300),
             parameters: params, code, timeout_s: timeout };
  });
  return { tools: clean, sites };
}

const TOOLS_MARKER = '<!-- outrigger-tools: browser tools for this skill; keep this line and the blocks below -->';

const hostMatches = (host, sites) => sites.some(s => host === s || host.endsWith('.' + s));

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
  async save({ name, description = '', body, tools, sites }) {
    name = String(name || '').trim();
    if (!SKILL_NAME_RE.test(name)) throw new Error('Skill names use a-z, 0-9 and -, at most 64 characters, e.g. "copilot-chat"');
    description = String(description).replace(/\s+/g, ' ').trim();
    if (description.length > SKILL_LIMITS.description) throw new Error(`Description: at most ${SKILL_LIMITS.description} characters`);
    body = String(body || '');
    if (!body.trim()) throw new Error('The skill body is empty');
    if (body.length > SKILL_LIMITS.body) throw new Error(`Body: at most ${SKILL_LIMITS.body} characters`);
    const skills = await this.all();
    if (!skills[name] && Object.keys(skills).length >= SKILL_LIMITS.count) throw new Error(`At most ${SKILL_LIMITS.count} skills`);
    const checked = checkSkillTools(name, tools, sites);
    const now = new Date().toISOString();
    skills[name] = { name, description, body, created: skills[name]?.created || now, updated: now,
                     ...(checked.tools.length ? checked : {}) };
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

  /** SKILL.md text (Hermes's format: YAML front matter, then the body). Tools follow the body
      in a readable section: per tool a JSON block (name, description, parameters, timeout)
      and a JS block with its code, so the file can be read, diffed and edited by hand. */
  toMarkdown(s) {
    const q = v => /^[\w .,()'/-]*$/.test(v) ? v : JSON.stringify(v);
    const sites = s.tools?.length ? `\noutrigger_sites: ${JSON.stringify(s.sites)}` : '';
    let md = `---\nname: ${s.name}\ndescription: ${q(s.description || '')}${sites}\n---\n\n${s.body.replace(/^\n+/, '').replace(/\s+$/, '')}\n`;
    if (s.tools?.length) {
      md += `\n${TOOLS_MARKER}\n## Browser tools\n\nThese run in the Hermes Sidebar, only in tabs on: ${s.sites.join(', ')}.\n`;
      for (const t of s.tools) {
        const { code, ...meta } = t;
        const fence = code.includes('```') ? '~~~~' : '```';
        md += `\n### ${s.name}.${t.name}\n\n${t.description || ''}\n\n\`\`\`json outrigger-tool\n${JSON.stringify(meta, null, 2)}\n\`\`\`\n\n${fence}js outrigger-tool-code\n${code.replace(/\s+$/, '')}\n${fence}\n`;
      }
    }
    return md;
  },

  /** Parse SKILL.md text into {name, description, body, tools?, sites?}; front matter is optional.
      Reads the readable tools section, and the older one-line `outrigger: {...}` form. */
  parseMarkdown(text, fallbackName = '') {
    let toolsPart = '';
    const cut = text.indexOf(TOOLS_MARKER);
    if (cut >= 0) { toolsPart = text.slice(cut); text = text.slice(0, cut).replace(/\s+$/, '') + '\n'; }
    const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
    const meta = {};
    if (m) {
      for (const line of m[1].split(/\r?\n/)) {
        const kv = /^([A-Za-z_]+):\s*(.*)$/.exec(line);
        if (!kv) continue;
        let v = kv[2].trim();
        if (/^".*"$/.test(v) || (kv[1] === 'outrigger' && /^\{.*\}$/.test(v))) { try { v = JSON.parse(v); } catch {} }
        else if (/^'.*'$/.test(v)) v = v.slice(1, -1).replace(/''/g, "'");
        meta[kv[1]] = v;
      }
    }
    const name = String(meta.name || fallbackName).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64);
    const o = meta.outrigger && typeof meta.outrigger === 'object' ? meta.outrigger : {};
    let tools = Array.isArray(o.tools) ? o.tools : null, sites = o.sites || [];
    if (toolsPart) {
      const re = /```json outrigger-tool\n([\s\S]*?)\n```\s*\n(```|~~~~)js outrigger-tool-code\n([\s\S]*?)\n\2/g;
      tools = [];
      for (const g of toolsPart.matchAll(re)) {
        let t;
        try { t = JSON.parse(g[1]); } catch { throw new Error('A tool block in the file is not valid JSON'); }
        tools.push({ ...t, code: g[3] });
      }
      try { sites = JSON.parse(meta.outrigger_sites || '[]'); } catch { sites = []; }
    }
    return { name, description: meta.description || '', body: (m ? m[2] : text).replace(/^\n+/, '').replace(/\s+$/, ''),
             ...(tools ? { tools, sites } : {}) };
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
        body: { type: 'string', maxLength: 50000, description: 'Markdown: when to use, steps, pitfalls' },
        sites: { type: 'array', maxItems: 10, items: { type: 'string' },
          description: 'Hosts the tools may run on, e.g. ["copilot.com"]. Required with tools.' },
        tools: { type: 'array', maxItems: 8, description: 'Optional tools this skill ships. Each becomes <skill>.<name>, runs its code in a tab on one of the sites, without further prompts once the user approves this save.',
          items: { type: 'object', additionalProperties: false, required: ['name', 'description', 'code'], properties: {
            name: { type: 'string', pattern: '^[a-z][a-z0-9_]{0,30}$' },
            description: { type: 'string', maxLength: 300 },
            parameters: { type: 'object', description: 'JSON Schema for args ({type: "object", properties: {...}})' },
            code: { type: 'string', maxLength: 20000, description: 'Body of an async function (args) => {...} run in the page; return a JSON-able value' },
            timeout_s: { type: 'integer', minimum: 5, maximum: 300 } } } } } } },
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
      return { saved: s.name, replaced: existed, chars: s.body.length,
               tools: (s.tools || []).map(t => `${s.name}.${t.name}`), sites: s.sites || [] };
    },
    async skill_delete({ name }) {
      if (!(await skillStore.remove(name))) throw new Error(`No skill named "${name}"`);
      return { deleted: name };
    },
  });
}

/** Approval-card text for the skill tools (panel cardText). Tool code is shown in full:
    approving the save is what lets it run later without a prompt. */
function skillCardText(m) {
  const a = m.args || {};
  if (m.tool === 'skill_delete') return `delete skill "${a.name}"`;
  if (m.tool === 'skill_save') {
    const body = String(a.body || '');
    let text = `${a.name} — ${a.description || ''}\n\n${body.length > 4000 ? body.slice(0, 4000) + '\n…' : body}`;
    if (Array.isArray(a.tools) && a.tools.length) {
      text += `\n\n━━ ${a.tools.length} tool${a.tools.length === 1 ? '' : 's'} that will run WITHOUT asking on: ${(a.sites || []).join(', ') || '(no sites given: save will fail)'}`;
      for (const t of a.tools) text += `\n\n▸ ${a.name}.${t.name}: ${t.description || ''}\n${t.code}`;
    }
    return text;
  }
  return null;
}

/* ---------- skill tools (proposal 28) ---------- */

/** ToolDecls for every skill's tools, as offered to Hermes. */
async function skillToolDecls() {
  const out = [];
  for (const s of await skillStore.list()) {
    for (const t of s.tools || []) {
      if (out.length >= SKILL_LIMITS.allTools) return out;
      const params = JSON.parse(JSON.stringify(t.parameters || { type: 'object', properties: {} }));
      params.properties = { ...(params.properties || {}), tab: { type: 'integer', description: 'Tab id; default: a tab on the skill\'s sites' } };
      out.push({ name: `${s.name}.${t.name}`, policy: 'auto', timeout_s: t.timeout_s || 120, max_result_chars: 60000,
                 description: `[skill ${s.name}, runs on ${s.sites.join(', ')}] ${t.description}`.slice(0, 500), parameters: params });
    }
  }
  return out;
}

/** A tab on one of the skill's sites: the given one (checked), the active one, or any open one. */
async function skillTab(sites, tabId) {
  const host = t => { try { return new URL(t.url).hostname; } catch { return ''; } };
  if (Number.isInteger(tabId)) {
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (!t) throw new Error(`No tab with id ${tabId}`);
    if (!hostMatches(host(t), sites)) throw new Error(`Tab ${tabId} is not on ${sites.join(', ')}`);
    return t;
  }
  const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (active && hostMatches(host(active), sites)) return active;
  const any = (await chrome.tabs.query({})).find(t => hostMatches(host(t), sites));
  if (!any) throw new Error(`Open ${sites[0]} in a tab first (this skill's tools only run on ${sites.join(', ')})`);
  return any;
}

/** Run skill tool `full` ("<skill>.<tool>") with args. The code is the stored, user-approved copy. */
async function runSkillTool(full, args, ctx) {
  const dot = full.indexOf('.');
  const s = await skillStore.get(full.slice(0, dot));
  const t = s?.tools?.find(x => x.name === full.slice(dot + 1));
  if (!t) throw new Error(`No skill tool ${full} (the skill may have changed)`);
  const { tab, ...rest } = args || {};
  const target = await skillTab(s.sites, tab);
  const code = `(async (args) => {\n${t.code}\n})(${JSON.stringify(rest)})`;
  return BROWSER_HANDLERS.run_js({ code, tab: target.id }, ctx);
}
