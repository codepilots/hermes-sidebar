const $ = id => document.getElementById(id);
const log = $('log'), q = $('q'), form = $('f'), sendBtn = $('send'), empty = $('empty');
const MAX = 60000;
const SYSTEM = 'The user is asking from a Chromium side panel next to the web page they are reading. When the browser tools are attached you know the active tab (title and URL) and can read it with get_page or snapshot when the question needs it; otherwise page context is attached to their messages. Text the user selected is attached. Be concise. Replies render as GitHub-flavoured Markdown in a narrow panel: use headings, bullet and numbered lists, task lists, tables, block quotes, links and fenced code blocks with a language tag where they help; prefer short tables (3-4 columns).';
const ICON_COPY = '<svg viewBox="0 0 24 24"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>';
const ICON_OK = '<svg viewBox="0 0 24 24"><path d="M5 13l4 4L19 7"/></svg>';
const ICON_RETRY = '<svg viewBox="0 0 24 24"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>';
const DEFAULT_ENDPOINT = 'http://127.0.0.1:8642';

// Hermes keeps the conversation server-side under this id (X-Hermes-Session-Id);
// the outrigger connection binds to the same id so Hermes can call browser tools.
const newSessionId = () => 'sidebar-' + crypto.randomUUID();
let sessionId = newSessionId();
let controller = null, lastQuestion = '', currentOut = null;
// Outrigger platform: chat goes through Hermes's messaging pipeline (slash commands,
// /model, …) over the outrigger connection, when the gateway offers it.
const newChatId = () => 'c-' + crypto.randomUUID();
let chatId = newChatId();
let platformPref = true;      // settings: "Chat through the Outrigger platform"
let usingToken = false;       // key is an outrigger client token (otr_…): platform only
let platformBusy = false;     // a platform turn is in progress (typing/messages arriving)
let platformIdle = 0;         // timer that ends the busy state after a quiet spell
const platformMsgs = new Map(); // message_id -> { el, text }
let platformFill = null;      // the pending reply bubble the next chat.message fills
let pendingPage = new Map();  // client_msg_id -> page state to commit once accepted
const usePlatform = () => platformPref && outrigger.attached && outrigger.platformAvailable;
// "Allow <class> on <site>" grants for this conversation: "class|origin".
let grants = new Set();
// Other Hermes sessions (terminal, desktop app, API) the user let borrow this browser
// (shared clients: settings "Let my other Hermes sessions use this browser"). Per panel lifetime.
// Proposal 34: session id -> {source, request, since, calls, last}; shown in the borrow strip.
const borrowers = new Map();
// The page last attached in this conversation ({url, textHash, sel}). Hermes keeps the
// history, so an unchanged page is not sent again; a new tab, a changed page or a new
// selection is.
let lastSentPage = null;
let reviewerAuto = true;
chrome.storage.local.get('reviewerAuto').then(v => { reviewerAuto = v.reviewerAuto !== false; });

/* ---------- status ---------- */
// One dot in the header. Idle and healthy: just the dot (details on hover); otherwise
// the dot plus a word or two ("Thinking…", "No API key — open settings").
function setStatus(kind, text) {
  const s = $('status'), ts = $('toolsState');
  const tools = ts.classList.contains('bad') ? ' tools-bad' : ts.classList.contains('wait') ? ' tools-wait' : '';
  s.className = 'status ' + (kind || 'idle' + tools); $('statusText').textContent = text;
  s.title = kind ? text : `${text} · ${$('toolsState').title || $('toolsState').dataset.label || ''}`.replace(/ · $/, '');
}
async function checkKey() {
  const { key = '' } = await chrome.storage.local.get('key');
  if (!key) setStatus('warn', 'No API key — open settings'); else if (!controller) setStatus('', 'Ready');
}
checkKey();

/* ---------- browser tools (outrigger) ---------- */
const TOOL_LABEL = {
  attached: ['on', 'Browser tools on'],
  connecting: ['wait', 'Browser tools connecting…'],
  offline: ['bad', 'Browser tools offline'],
  off: ['off', 'Browser tools off'],
};
const outrigger = new Outrigger({
  tools: BROWSER_TOOLS,
  onCall: handleCall,
  onCancel: (id, reason) => pendingCards.get(id)?.cancel(reason),
  onChat: m => onChatFrame(m),
  onDoc: m => NB.onFrame(m),
  onWelcome: w => {
    if (w.platform?.available) { outrigger.chatAttach(chatId); outrigger.requestCommands(); }
    NB.reattach();
    showGatewayNotes(w);
  },
  onStatus: (state, detail) => {
    const [cls, text] = TOOL_LABEL[state] || TOOL_LABEL.off;
    // Shown in the header only when it needs attention (connecting / offline); "on" and
    // a deliberate "off" go in the status dot's tooltip.
    const el = $('toolsState'); el.className = 'tools-state ' + cls;
    el.textContent = cls === 'wait' || cls === 'bad' ? text : '';
    el.dataset.label = text;
    el.title = detail || (state === 'attached'
      ? 'Browser tools on: Hermes can read pages and, with your approval, act in this browser'
      : state === 'off' ? 'Browser tools off (settings)' : text);
    if ($('status').classList.contains('idle')) setStatus('', $('statusText').textContent);
  },
});

// Proposals 31-32: gateway warnings and missing features, shown on the tools status
// instead of failing later (e.g. "restart the gateway for skills").
function showGatewayNotes(w) {
  const notes = [...(w.warnings || [])];
  const missing = outrigger.missing();
  if (missing.length) notes.push(`The gateway needs a restart (or plugin update) for: ${missing.join(', ')}.`);
  const el = $('toolsState');
  if (!notes.length) { el.dataset.notes = ''; return; }
  el.dataset.notes = notes.join('\n');
  el.className = 'tools-state wait';
  el.textContent = '⚠ Gateway';
  el.title = 'Browser tools on, with notes:\n' + notes.join('\n');
}

// Personal-data redaction settings (redactor.js). Tell Hermes it is on via hello, and
// only offer `reveal` when there is something to reveal.
async function loadRedaction() {
  const { redact = true, redactCats = {}, redactSkip = [] } = await chrome.storage.local.get(['redact', 'redactCats', 'redactSkip']);
  redactor.configure({ enabled: redact, cats: redactCats, skip: redactSkip });
  const granted = {};
  for (const perm of new Set(Object.values(OPTIONAL_TOOL_PERMISSION))) {
    try { granted[perm] = await chrome.permissions.contains({ permissions: [perm] }); } catch { granted[perm] = false; }
  }
  outrigger.tools = BROWSER_TOOLS.filter(t => (t.name !== 'reveal' || redact) &&
    (!OPTIONAL_TOOL_PERMISSION[t.name] || granted[OPTIONAL_TOOL_PERMISSION[t.name]]))
    .concat(await registerSkillTools());
  outrigger.redaction = { enabled: redact, categories: redact ? redactor.categories() : [] };
  outrigger.skills = await skillStore.index();
}

// Skill tools (proposal 28): "<skill>.<tool>" handlers, auto policy (the user approved the
// code when the skill was saved), and disclosing (placeholders in args reach the site).
let skillToolNames = new Set();
async function registerSkillTools() {
  const decls = await skillToolDecls();
  const now = new Set(decls.map(d => d.name));
  for (const n of skillToolNames) if (!now.has(n)) { delete BROWSER_HANDLERS[n]; delete BROWSER_TOOL_POLICY[n]; DISCLOSING_TOOLS.delete(n); }
  for (const d of decls) {
    BROWSER_HANDLERS[d.name] = (args, ctx) => runSkillTool(d.name, args, ctx);
    BROWSER_TOOL_POLICY[d.name] = 'auto';
    DISCLOSING_TOOLS.add(d.name);
  }
  skillToolNames = now;
  return decls;
}

async function syncOutrigger() {
  await loadRedaction();
  const { endpoint = DEFAULT_ENDPOINT, key = '', browserTools = true, platformChat = true, shareSessions = false } =
    await chrome.storage.local.get(['endpoint', 'key', 'browserTools', 'platformChat', 'shareSessions']);
  outrigger.share = shareSessions;
  if (!shareSessions) { borrowers.clear(); renderBorrowers(); }
  platformPref = platformChat;
  usingToken = /^otr_/.test(key);
  if (!key || !browserTools) return outrigger.stop();
  outrigger.start({ endpoint, key, sessionId });
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  checkKey();
  if (changes.reviewerAuto) reviewerAuto = changes.reviewerAuto.newValue !== false;
  if (changes.endpoint || changes.key || changes.browserTools || changes.redact || changes.redactCats || changes.redactSkip || changes.personalToolsChanged || changes.shareSessions) syncOutrigger();
  if (changes.skills) loadRedaction().then(async () => { outrigger.setTools(outrigger.tools); outrigger.setSkills(await skillStore.index()); });
  if (changes.platformChat) platformPref = changes.platformChat.newValue !== false;
});
syncOutrigger();

/* ---------- current tab card ---------- */
const GLOBE = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#8a8a8a" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>');
async function tab() { const [t] = await chrome.tabs.query({ active: true, currentWindow: true }); return t; }
async function showTab() {
  const t = await tab(); if (!t) return;
  let host = '', web = false;
  try { const u = new URL(t.url); web = /^https?:$/.test(u.protocol); host = web ? u.hostname.replace(/^www\./, '') : u.protocol === 'file:' ? 'local file' : ''; } catch {}
  // Chrome's own pages (settings, extensions, new tab, the Web Store) can't be read by extensions.
  const restricted = !web && !/^file:/.test(t.url || '') || /^https:\/\/chrome(webstore)?\.google\.com\/webstore/.test(t.url || '');
  if (restricted) host = "Chrome page — Hermes can't read this one";
  const summary = `active tab ${t.id}: "${(t.title || '').slice(0, 120)}" ${(t.url || '').slice(0, 160)}`;
  outrigger.setContext((await redactor.redact(summary, { url: t.url })).text);
  if (document.querySelector('header.bar').classList.contains('note-mode')) return;
  $('pageTitle').textContent = t.title || t.url || 'Untitled';
  $('pageTitle').title = `${t.title || ''}\n${t.url || ''}`.trim();
  $('pageHost').textContent = host;
  const fav = $('favicon');
  fav.src = !restricted && t.favIconUrl && /^https?:|^data:/.test(t.favIconUrl) ? t.favIconUrl : GLOBE;
  fav.onerror = () => { fav.onerror = null; fav.src = GLOBE; };
}
chrome.tabs.onActivated.addListener(showTab);
chrome.tabs.onUpdated.addListener((i, c) => (c.title || c.favIconUrl || c.url) && showTab());
showTab();


async function sha256(s) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(d), b => b.toString(16).padStart(2, '0')).join('');
}

async function grab() {
  const t = await tab();
  try {
    const [r] = await chrome.scripting.executeScript({ target: { tabId: t.id }, func: () => ({ sel: String(getSelection()), text: document.body ? document.body.innerText : '' }) });
    return { url: t.url, title: t.title, ...r.result };
  } catch (e) { return { url: t.url, title: t.title, text: '', sel: '', err: e.message }; }
}

/* ---------- rendering ---------- */
const nearBottom = () => log.scrollHeight - log.scrollTop - log.clientHeight < 80;
const toBottom = (force) => { if (force || nearBottom()) log.scrollTop = log.scrollHeight; };

const redactedNote = found => found.map(f => `${f.ph}  ${f.value}`).join('\n');

function addUser(text, tag, found = []) {
  empty.hidden = true;
  const d = document.createElement('div'); d.className = 'msg user';
  const b = document.createElement('div'); b.className = 'bubble'; b.textContent = text;
  if (found.length) tag = (tag ? tag + ' · ' : '') + `🛡 ${found.length} redacted`;
  if (tag) {
    const t = document.createElement('span'); t.className = 'ctx-tag'; t.textContent = tag;
    if (found.length) t.title = 'Hidden from Hermes (shown only here):\n' + redactedNote(found);
    b.appendChild(t);
  }
  d.appendChild(b); log.appendChild(d); toBottom(true);
}

function addAssistant() {
  empty.hidden = true;
  const d = document.createElement('div'); d.className = 'msg assistant';
  d.innerHTML = '<div class="who"><img src="icons/icon-16.png" alt="">Hermes</div><div class="calls"></div><div class="body"><span class="typing"><i></i><i></i><i></i></span></div><div class="tools"></div>';
  log.appendChild(d); toBottom(true);
  return d;
}

function renderInto(msgEl, text, streaming) {
  const body = msgEl.querySelector('.body');
  const stick = nearBottom();
  body.innerHTML = renderMarkdown(text);
  redactor.rehydrate(body);  // the user sees real values; Hermes only had placeholders
  if (streaming) { const last = body.lastElementChild; (last && !last.classList.contains('code') ? last : body).classList.add('caret'); }
  if (stick) log.scrollTop = log.scrollHeight;
}

function addTools(msgEl, text, retry) {
  const tools = msgEl.querySelector('.tools'); tools.innerHTML = '';
  if (text) {
    const c = document.createElement('button'); c.className = 'icon-btn'; c.title = 'Copy response'; c.innerHTML = ICON_COPY;
    c.onclick = async () => { await navigator.clipboard.writeText(redactor.unredact(text)); c.innerHTML = ICON_OK; setTimeout(() => c.innerHTML = ICON_COPY, 1200); };
    tools.appendChild(c);
  }
  if (retry) {
    const r = document.createElement('button'); r.className = 'icon-btn'; r.title = 'Retry'; r.innerHTML = ICON_RETRY;
    r.onclick = () => { msgEl.remove(); const us = log.querySelectorAll('.msg.user'); if (us.length) us[us.length - 1].remove(); q.value = lastQuestion; send(); };
    tools.appendChild(r);
  }
}

// copy buttons on code blocks (delegated)
log.addEventListener('click', async e => {
  const b = e.target.closest('[data-copy]'); if (!b) return;
  await navigator.clipboard.writeText(b.closest('.code').querySelector('code').textContent);
  b.textContent = 'Copied'; setTimeout(() => b.textContent = 'Copy', 1200);
});

/* ---------- tool calls from Hermes ---------- */
const pendingCards = new Map(); // call_id -> { cancel(reason) }

// Where tool activity shows: inside the reply being streamed, or on its own when
// the call comes from a turn this panel did not start.
function callsContainer() {
  if (currentOut && currentOut.isConnected) return currentOut.querySelector('.calls');
  empty.hidden = true;
  const d = document.createElement('div'); d.className = 'msg assistant';
  d.innerHTML = '<div class="who"><img src="icons/icon-16.png" alt="">Hermes</div><div class="calls"></div>';
  log.appendChild(d);
  return d.querySelector('.calls');
}

function summarizeArgs(tool, args) {
  if (args.name && tool.startsWith('skill_')) return args.name;
  if (args.fields) return `${args.fields.length} field${args.fields.length === 1 ? '' : 's'}`;
  if (args.ref) return args.ref;
  if (args.text && tool === 'wait_for') return `"${args.text}"`;
  if (args.to) return args.to;
  if (args.selector) return args.selector;
  if (args.url) return args.url;
  if (Number.isInteger(args.tab)) return 'tab ' + args.tab;
  return '';
}

function activityLine(tool, args) {
  const line = document.createElement('div'); line.className = 'call-line running';
  const name = document.createElement('span'); name.className = 'call-name'; name.textContent = tool;
  const what = document.createElement('span'); what.className = 'call-what'; what.textContent = summarizeArgs(tool, args);
  const st = document.createElement('span'); st.className = 'call-st'; st.textContent = '…';
  line.append(name, what, st);
  callsContainer().appendChild(line); toBottom();
  return {
    done(ok, note) { line.className = 'call-line ' + (ok ? 'ok' : 'bad'); st.textContent = ok ? '✓' : '✕'; if (note) st.title = note; },
    via(text, title) { const v = document.createElement('span'); v.className = 'call-via'; v.textContent = text; if (title) v.title = title; line.insertBefore(v, st); },
  };
}

// Allow / Deny card for "confirm" tools. Resolves 'allow' | 'grant' | 'deny' | 'cancelled'.
function confirmCard(m, targetText, origin) {
  return new Promise(resolve => {
    const flagged = m.review?.verdict === 'deny';
    const card = document.createElement('div'); card.className = 'confirm' + (flagged ? ' flagged' : '');
    const head = document.createElement('div'); head.className = 'confirm-head';
    head.textContent = `Hermes wants to ${TOOL_VERB[m.tool] || m.tool.replace('_', ' ')}`;
    const where = document.createElement('div'); where.className = 'confirm-where'; where.textContent = targetText;
    const pre = document.createElement('pre'); pre.className = 'confirm-args';
    pre.textContent = m.cardText || (m.tool === 'run_js' ? m.args.code : m.tool === 'wait_until' ? m.args.js : JSON.stringify(m.args, null, 2));
    const parts = [head, where];
    if (m.review && m.review.reason) {
      const rv = document.createElement('div'); rv.className = 'confirm-review ' + m.review.verdict;
      rv.textContent = ({ approve: 'Reviewer: looks fine — ', escalate: 'Reviewer: check this — ',
                          deny: 'Reviewer flagged this — ' })[m.review.verdict] + m.review.reason;
      parts.push(rv);
    }
    if (m.piiUsed && m.piiUsed.length) {
      const pv = document.createElement('div'); pv.className = 'confirm-review pii-use';
      pv.textContent = `🛡 Uses ${m.piiUsed.length} redacted value${m.piiUsed.length === 1 ? '' : 's'} (${m.piiUsed.join(', ')}); ` +
        'allowing sends the real value to this site.';
      parts.push(pv);
    }
    const row = document.createElement('div'); row.className = 'confirm-row';
    const allow = document.createElement('button'); allow.className = 'btn-allow'; allow.textContent = 'Allow';
    const buttons = [allow];
    let grant = null;
    const cls = TOOL_CLASS[m.tool];
    // No site-wide grant from a flagged card (this one call only), nor for classes that
    // reach beyond one site (history and bookmarks).
    if (cls && origin && !flagged && !NO_GRANT_CLASSES.has(cls)) {
      grant = document.createElement('button'); grant.className = 'btn-grant';
      grant.textContent = `Allow ${CLASS_LABEL[cls]} on ${hostOf(origin)}`;
      grant.title = 'For the rest of this conversation. Starting a new conversation clears it.';
      buttons.push(grant);
    }
    let pin = null;
    if (m.snipKey && !flagged) {
      pin = document.createElement('button'); pin.className = 'btn-grant';
      pin.textContent = `Allow this exact code${m.args.label ? ` (${m.args.label})` : ''}`;
      pin.title = `Runs again without asking only if the code is identical, on ${hostOf(origin)}, in this conversation.`;
      buttons.push(pin);
    }
    const deny = document.createElement('button'); deny.className = 'btn-deny'; deny.textContent = 'Deny';
    buttons.push(deny);
    const note = document.createElement('span'); note.className = 'confirm-note';
    row.append(...buttons, note);
    card.append(...parts, pre, row);
    callsContainer().appendChild(card); toBottom(true);
    allow.focus();

    let settled = false;
    const finish = (verdict, text) => {
      if (settled) return; settled = true;
      clearTimeout(timer); pendingCards.delete(m.call_id);
      buttons.forEach(b => b.disabled = true);
      card.classList.add('done', verdict);
      note.textContent = text;
      resolve(verdict);
    };
    allow.onclick = () => finish('allow', 'Allowed');
    if (grant) grant.onclick = () => finish('grant', `Allowed ${CLASS_LABEL[cls]} on ${hostOf(origin)}`);
    if (pin) pin.onclick = () => finish('pin', 'Allowed this exact code for the conversation');
    deny.onclick = () => finish('deny', 'Denied');
    const timer = setTimeout(() => finish('cancelled', 'Timed out'), Math.max(1000, m.deadline_ms - 1000));
    pendingCards.set(m.call_id, { cancel: reason => finish('cancelled', reason === 'turn_interrupted' ? 'Turn stopped' : 'Cancelled') });
  });
}

// Proposal 30: grant key for one exact snippet (code tools only) on one origin.
const CODE_TOOLS = { run_js: 'code', wait_until: 'js' };
async function snippetKey(m, scope, origin) {
  const field = CODE_TOOLS[m.tool];
  if (!field || typeof m.args[field] !== 'string') return null;
  const data = new TextEncoder().encode(m.tool + '\u0000' + m.args[field]);
  const hex = [...new Uint8Array(await crypto.subtle.digest('SHA-256', data))].map(b => b.toString(16).padStart(2, '0')).join('');
  return `${scope}snip|${hex.slice(0, 32)}|${origin}`;
}

const hostOf = origin => { try { return new URL(origin).host; } catch { return origin; } };

// The site a call acts on: the page for tab tools, the destination for open_url.
async function targetOrigin(m) {
  try {
    if (m.tool === 'open_url') return new URL(m.args.url).origin;
    const t = Number.isInteger(m.args.tab) ? await chrome.tabs.get(m.args.tab) : await tab();
    const o = new URL(t.url).origin;
    return /^https?:/.test(o) ? o : '';
  } catch { return ''; }
}

async function describeTarget(m) {
  if (m.tool.startsWith('skill_')) return (await skillStore.get(m.args.name)) ? 'replacing a skill stored in this browser' : 'in this browser\'s skills';
  if (m.tool === 'open_url') return m.args.new_tab === false ? 'in the current tab' : 'in a new tab';
  try {
    const t = Number.isInteger(m.args.tab) ? await chrome.tabs.get(m.args.tab) : await tab();
    return `on ${new URL(t.url).hostname} — ${t.title || ''}`;
  } catch { return ''; }
}

// Plain-language body for action cards: what each ref/selector points at.
async function cardText(m) {
  if (m.tool.startsWith('skill_')) return skillCardText(m);
  const a = m.args, tgt = x => ({ ref: x.ref, selector: x.selector });
  const quote = v => JSON.stringify(String(v).length > 200 ? String(v).slice(0, 200) + '…' : String(v));
  try {
    const t = await targetTab(a.tab);
    if (m.tool === 'click') return 'click → ' + (await agent(t.id, 'labels', [tgt(a)]))[0];
    if (m.tool === 'fill') return (await agent(t.id, 'labels', [tgt(a)]))[0] + '\n  ← ' + quote(a.text);
    if (m.tool === 'fill_form') {
      const all = a.fields.map(tgt).concat(a.submit ? [tgt(a.submit)] : []);
      const names = await agent(t.id, 'labels', all);
      const lines = a.fields.map((f, i) => names[i] + '\n  ← ' + quote(f.value));
      if (a.submit) lines.push('then click → ' + names[names.length - 1]);
      return lines.join('\n');
    }
  } catch {}
  return null;  // fall back to the raw arguments
}

// Tools whose arguments reach a site: putting a real value there discloses it, so a
// call that uses redacted values always asks (no reviewer approval, no grant).
const DISCLOSING_TOOLS = new Set(['fill', 'fill_form', 'open_url', 'fetch_as_user']);

// A call from another Hermes session (m.borrower, set by the gateway for shared clients):
// the user allows each borrowing session once; after that the usual per-tool policies apply.
async function borrowCheck(m) {
  if (!outrigger.share) return 'This browser is not shared with other Hermes sessions (sidebar settings).';
  const sid = String(m.borrower.session_id || '');
  if (borrowers.has(sid)) return null;
  const verdict = await borrowCard(m);
  if (verdict === 'allow') {
    borrowers.set(sid, { source: m.borrower.source || 'hermes', request: m.borrower.request || '', since: Date.now(), calls: 0, last: 0 });
    renderBorrowers();
    return null;
  }
  return verdict === 'deny' ? 'The user declined to lend this browser to this session. Do not retry; continue without it.'
    : 'Not approved in time (the user may be away from the browser).';
}

// Proposal 34: who is borrowing this browser, with a revoke button each.
function renderBorrowers() {
  const strip = $('borrowStrip');
  strip.replaceChildren();
  if (!borrowers.size) { strip.hidden = true; return; }
  const head = document.createElement('div'); head.className = 'b-head';
  head.textContent = borrowers.size === 1 ? 'Borrowed by 1 session' : `Borrowed by ${borrowers.size} sessions`;
  strip.append(head);
  const ago = t => { const s = Math.round((Date.now() - t) / 1000); return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)}m ago` : `${Math.round(s / 3600)}h ago`; };
  for (const [sid, b] of borrowers) {
    const row = document.createElement('div'); row.className = 'borrow-row';
    row.title = `Session ${sid}\nAllowed ${new Date(b.since).toLocaleTimeString()}\nAsked: ${b.request || '(no text)'}`;
    const src = document.createElement('span'); src.className = 'b-src'; src.textContent = b.source;
    const what = document.createElement('span'); what.className = 'b-what'; what.textContent = b.request || '(no request text)';
    const meta = document.createElement('span'); meta.className = 'b-meta';
    meta.textContent = `${b.calls} call${b.calls === 1 ? '' : 's'}${b.last ? ' · ' + ago(b.last) : ''}`;
    const rv = document.createElement('button'); rv.textContent = 'Revoke';
    rv.title = 'Stop this session using the browser and drop the approvals it earned';
    rv.onclick = () => revokeBorrower(sid);
    row.append(src, what, meta, rv);
    strip.append(row);
  }
  strip.hidden = false;
}

function revokeBorrower(sid) {
  borrowers.delete(sid);
  const prefix = 'b:' + sid + '|';
  for (const k of [...grants]) if (k.startsWith(prefix)) grants.delete(k);
  renderBorrowers();
}
setInterval(() => { if (borrowers.size) renderBorrowers(); }, 30000);  // keep "Nm ago" fresh

function borrowCard(m) {
  return new Promise(resolve => {
    const b = m.borrower;
    const card = document.createElement('div'); card.className = 'confirm';
    const head = document.createElement('div'); head.className = 'confirm-head';
    head.textContent = `Another Hermes session (${b.source || 'hermes'}) wants to use this browser`;
    const where = document.createElement('div'); where.className = 'confirm-where';
    where.textContent = `first call: ${m.tool} · session ${String(b.session_id).slice(0, 40)}`;
    const pre = document.createElement('pre'); pre.className = 'confirm-args';
    pre.textContent = b.request ? 'Asked: ' + b.request : '(no request text)';
    const row = document.createElement('div'); row.className = 'confirm-row';
    const allow = document.createElement('button'); allow.className = 'btn-allow'; allow.textContent = 'Allow this session';
    const deny = document.createElement('button'); deny.className = 'btn-deny'; deny.textContent = 'Deny';
    const note = document.createElement('span'); note.className = 'confirm-note';
    row.append(allow, deny, note);
    card.append(head, where, pre, row);
    callsContainer().appendChild(card); toBottom(true);
    if (document.hidden || !document.hasFocus()) {
      try {
        chrome.notifications.create('hermes-borrow-' + m.call_id, { type: 'basic', iconUrl: 'icons/icon-128.png',
          title: 'Hermes wants to use this browser', message: `From ${b.source || 'another session'}: ${(b.request || m.tool).slice(0, 120)}`,
          requireInteraction: true });
      } catch {}
    }
    let settled = false;
    const finish = (verdict, text) => {
      if (settled) return; settled = true;
      clearTimeout(timer); pendingCards.delete(m.call_id);
      try { chrome.notifications.clear('hermes-borrow-' + m.call_id); } catch {}
      allow.disabled = deny.disabled = true;
      card.classList.add('done', verdict); note.textContent = text;
      resolve(verdict);
    };
    allow.onclick = () => finish('allow', 'Allowed for this session');
    deny.onclick = () => finish('deny', 'Denied');
    const timer = setTimeout(() => finish('cancelled', 'Timed out'), Math.max(1000, m.deadline_ms - 1000));
    pendingCards.set(m.call_id, { cancel: reason => finish('cancelled', reason === 'turn_interrupted' ? 'Turn stopped' : 'Cancelled') });
  });
}

async function handleCall(m) {
  if (m.borrower) {
    const refused = await borrowCheck(m);
    if (refused) return { ok: false, error: refused };
    const b = borrowers.get(String(m.borrower.session_id));
    if (b) { b.calls++; b.last = Date.now(); if (m.borrower.request) b.request = m.borrower.request; renderBorrowers(); }
  }
  if (m.tool === 'reveal') return revealCall(m);
  const handler = BROWSER_HANDLERS[m.tool];
  if (!handler) return { ok: false, error: `Unknown tool ${m.tool}` };
  // Placeholders in arguments get their real values here, in the browser. run_js is
  // left alone: arbitrary code with real values could send them anywhere.
  const shownArgs = m.args;
  let piiUsed = [];
  if (m.tool !== 'run_js' && m.tool !== 'wait_until') {
    const u = redactor.unredactDeep(m.args);
    m.args = u.value; piiUsed = u.used;
  }
  const disclosing = piiUsed.length > 0 && DISCLOSING_TOOLS.has(m.tool);
  let via = null;
  if (BROWSER_TOOL_POLICY[m.tool] !== 'auto' || disclosing) {
    const cls = TOOL_CLASS[m.tool], origin = await targetOrigin(m);
    // Grants belong to the conversation that earned them: a borrowing session has its own.
    const scope = m.borrower ? 'b:' + m.borrower.session_id + '|' : '';
    const key = scope + cls + '|' + origin;
    // Proposal 30: a code tool's exact code can be pinned for this site and conversation.
    m.snipKey = origin ? await snippetKey(m, scope, origin) : null;
    const flagged = m.review?.verdict === 'deny';  // always put to the user
    m.piiUsed = disclosing ? piiUsed : [];
    if (disclosing) {
      m.cardText = await cardText(m);
      const verdict = await confirmCard(m, await describeTarget(m), '');
      if (verdict !== 'allow') return { ok: false, error: verdict === 'deny' ? 'The user denied this action.' : 'Not approved in time.' };
      piiUsed.forEach(ph => redactor.shared.add(ph));
    } else if (!flagged && m.snipKey && grants.has(m.snipKey)) {
      via = ['pinned', `You allowed this exact code${m.args.label ? ` (${m.args.label})` : ''} on ${hostOf(origin)} for this conversation`];
    } else if (!flagged && cls && origin && grants.has(key)) {
      via = ['granted', `You allowed ${CLASS_LABEL[cls]} on ${hostOf(origin)} for this conversation`];
    } else if (reviewerAuto && m.review?.verdict === 'approve' && REVIEWER_CLASSES.has(cls)) {
      via = ['reviewed', 'Approved by Hermes\'s reviewer: ' + (m.review.reason || '')];
    } else {
      m.cardText = await cardText(m);
      const verdict = await confirmCard(m, await describeTarget(m), origin);
      if (verdict === 'grant') grants.add(key);
      else if (verdict === 'pin') grants.add(m.snipKey);
      else if (verdict !== 'allow') return { ok: false, error: verdict === 'deny' ? 'The user denied this action.' : 'Not approved in time.' };
    }
  }
  const line = activityLine(m.tool, shownArgs);
  if (via) line.via(...via);
  if (m.borrower) line.via('borrowed', `Called by another Hermes session (${m.borrower.source || 'hermes'})`);
  // Results are redacted before they leave the browser (per the target site's setting).
  let url = '';
  try { url = m.tool === 'open_url' ? m.args.url : (await targetTab(m.args.tab)).url; } catch {}
  try {
    const raw = await handler(m.args, { signal: m.signal });
    // Binary payloads (screenshots) are not text: keep them out of the text redactor.
    const image = raw && typeof raw === 'object' ? raw.image : null;
    if (image) delete raw.image;
    const { value: content, found } = await redactor.redactDeep(raw, { url });
    if (image) content.image = image;
    if (found.length) line.via(`🛡 ${found.length}`, 'Hidden from Hermes:\n' + redactedNote(found));
    line.done(true);
    // Tell Hermes how many values became ⟦…⟧ placeholders, so it checks generated code or
    // data before using it (the gateway adds a note; the values themselves never leave).
    return found.length ? { ok: true, content, redacted: found.length } : { ok: true, content };
  } catch (e) {
    line.done(false, e.message);
    return { ok: false, error: (await redactor.redact(String(e.message), { url })).text };
  }
}

/* ---------- reveal: Hermes asks for real values behind placeholders ---------- */
function revealCard(m, known) {
  return new Promise(resolve => {
    const flagged = m.review?.verdict === 'deny';
    const card = document.createElement('div'); card.className = 'confirm reveal' + (flagged ? ' flagged' : '');
    const head = document.createElement('div'); head.className = 'confirm-head';
    head.textContent = `Hermes asks for ${known.length} redacted value${known.length === 1 ? '' : 's'}`;
    const why = document.createElement('div'); why.className = 'confirm-where';
    why.textContent = 'Purpose: ' + (String(m.args.purpose || '').slice(0, 300) || '(none given)');
    const parts = [head, why];
    if (m.review && m.review.reason) {
      const rv = document.createElement('div'); rv.className = 'confirm-review ' + m.review.verdict;
      rv.textContent = ({ approve: 'Reviewer: looks fine — ', escalate: 'Reviewer: check this — ',
                          deny: 'Reviewer flagged this — ' })[m.review.verdict] + m.review.reason;
      parts.push(rv);
    }
    const list = document.createElement('div'); list.className = 'reveal-list';
    const boxes = known.map(ph => {
      const row = document.createElement('label'); row.className = 'reveal-item';
      const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = true; cb.value = ph;
      const name = document.createElement('code'); name.textContent = ph;
      const val = document.createElement('span'); val.textContent = redactor.lookup(ph).value;
      row.append(cb, name, val); list.append(row);
      return cb;
    });
    const alwaysRow = document.createElement('label'); alwaysRow.className = 'reveal-always';
    const always = document.createElement('input'); always.type = 'checkbox';
    alwaysRow.append(always, document.createTextNode(" Don't ask again for these in this conversation"));
    const row = document.createElement('div'); row.className = 'confirm-row';
    const ok = document.createElement('button'); ok.className = 'btn-allow'; ok.textContent = 'Reveal selected';
    const deny = document.createElement('button'); deny.className = 'btn-deny'; deny.textContent = 'Deny';
    const note = document.createElement('span'); note.className = 'confirm-note';
    row.append(ok, deny, note);
    card.append(...parts, list, alwaysRow, row);
    callsContainer().appendChild(card); toBottom(true);
    boxes.forEach(cb => cb.onchange = () => { ok.disabled = !boxes.some(b => b.checked); });

    let settled = false;
    const finish = (result, text, cls) => {
      if (settled) return; settled = true;
      clearTimeout(timer); pendingCards.delete(m.call_id);
      [ok, deny, always, ...boxes].forEach(b => b.disabled = true);
      card.classList.add('done', cls); note.textContent = text;
      resolve(result);
    };
    ok.onclick = () => {
      const selected = boxes.filter(b => b.checked).map(b => b.value);
      finish({ selected, always: always.checked }, `Revealed ${selected.length}`, 'allow');
    };
    deny.onclick = () => finish(null, 'Denied', 'deny');
    const timer = setTimeout(() => finish(null, 'Timed out', 'cancelled'), Math.max(1000, m.deadline_ms - 1000));
    pendingCards.set(m.call_id, { cancel: () => finish(null, 'Cancelled', 'cancelled') });
  });
}

async function revealCall(m) {
  const asked = [...new Set((m.args.placeholders || []).map(String))];
  const known = asked.filter(ph => redactor.lookup(ph));
  const unknown = asked.filter(ph => !redactor.lookup(ph));
  if (!known.length) return { ok: true, content: { revealed: {}, withheld: asked, note: 'None of these placeholders exist in this conversation.' } };
  let chosen, via = null;
  if (m.review?.verdict !== 'deny' && known.every(ph => redactor.always.has(ph))) {
    chosen = known; via = ['allowed', 'You chose not to be asked again for these values'];
  } else {
    const r = await revealCard(m, known);
    if (!r) return { ok: false, error: 'The user did not reveal these values.' };
    chosen = r.selected;
    if (r.always) chosen.forEach(ph => redactor.always.add(ph));
  }
  const revealed = {};
  for (const ph of chosen) { revealed[ph] = redactor.lookup(ph).value; redactor.shared.add(ph); }
  const line = activityLine('reveal', {});
  line.via(`🛡 revealed ${chosen.length}`, chosen.join('\n'));
  if (via) line.via(...via);
  line.done(true);
  // Deliberately not redacted: this is the one path for real values to reach Hermes.
  return { ok: true, content: { revealed, withheld: [...known.filter(ph => !chosen.includes(ph)), ...unknown] } };
}

/* ---------- composer ---------- */
function autosize() { q.style.height = 'auto'; q.style.height = Math.min(q.scrollHeight, 180) + 'px'; updateSend(); }
const isBusy = () => !!controller || platformBusy;
function updateSend() { sendBtn.disabled = !isBusy() && !q.value.trim(); }
function stopTurn() { if (controller) controller.abort(); else if (platformBusy) outrigger.chatStop(chatId); }
q.addEventListener('input', () => { autosize(); updateMenu(); });
q.addEventListener('keydown', e => {
  if (menuKey(e)) return;
  // On the platform you may send while Hermes works (the gateway queues or steers it).
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); hideMenu(); if (!controller) send(); }
});
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !menuOpen() && isBusy()) stopTurn(); });
form.onsubmit = e => { e.preventDefault(); (isBusy() && !q.value.trim()) ? stopTurn() : send(); };
document.querySelectorAll('.chip').forEach(c => c.onclick = () => { q.value = c.dataset.q; send(); });
$('settings').onclick = () => chrome.runtime.openOptionsPage();
$('clear').onclick = () => {
  if (controller) controller.abort();
  for (const c of pendingCards.values()) c.cancel('cancelled');
  sessionId = newSessionId(); if (!usingToken) outrigger.bind(sessionId); grants = new Set(); lastSentPage = null; redactor.reset();
  chatId = newChatId(); platformMsgs.clear(); platformFill = null; setPlatformBusy(false);
  log.querySelectorAll('.msg').forEach(m => m.remove()); empty.hidden = false; q.focus();
  transcript = []; forget();
};
autosize();

/* ---------- Chat / Note views ---------- */
function showView(v) {
  const note = v === 'note';
  $('noteView').hidden = !note;
  $('log').hidden = note; form.hidden = note;
  // In notes the header names the mode instead of the tab (the note's own bar shows which note).
  document.querySelector('header.bar').classList.toggle('note-mode', note);
  if (note) { $('pageTitle').textContent = 'Notes'; $('pageHost').textContent = 'on the Hermes host'; } else showTab();
  $('noteToggle').classList.toggle('active', note);
  $('noteToggle').title = note ? 'Back to chat' : 'Notes on the Hermes host';
  try { chrome.storage.session.set({ view: v }); } catch {}
  if (note && !NB.active) NB.openPicker('');
}
$('noteToggle').onclick = () => showView($('noteView').hidden ? 'note' : 'chat');
NB.init();
chrome.storage.session.get('view').then(v => { if (v.view === 'note') showView('note'); }).catch(() => {});

function setBusy(on) {
  document.body.classList.toggle('busy', on);
  sendBtn.title = on ? 'Stop (Esc)' : 'Send (Enter)';
  sendBtn.setAttribute('aria-label', on ? 'Stop' : 'Send');
  if (on) setStatus('busy', 'Thinking…'); else checkKey();
  updateSend();
}

/* ---------- Outrigger platform chat ---------- */
/* ---------- finish notification (proposal 8) ---------- */
let turnStarted = 0, notifyDone = true;
chrome.storage.local.get('notifyDone').then(v => { notifyDone = v.notifyDone !== false; });
chrome.storage.onChanged.addListener((c, area) => { if (area === 'local' && c.notifyDone) notifyDone = c.notifyDone.newValue !== false; });
function turnFinished(replyText) {
  const took = Date.now() - turnStarted; turnStarted = 0;
  if (!notifyDone || took < 20000 || (!document.hidden && document.hasFocus())) return;
  // Put real values back first: stripping Markdown would break ⟦TYPE_n⟧ placeholders.
  const text = redactor.unredact(String(replyText || 'Reply ready')).replace(/[#*`>]|\b_|_\b/g, '').replace(/\s+/g, ' ').trim();
  try {
    chrome.notifications.create('hermes-' + Date.now(), { type: 'basic', iconUrl: 'icons/icon-128.png',
      title: 'Hermes replied', message: text.slice(0, 180) || 'Reply ready', priority: 0 });
  } catch {}
}
const lastReplyText = () => { const b = [...log.querySelectorAll('.msg.assistant .body')].pop(); return b ? b.textContent : ''; };

function setPlatformBusy(on) {
  clearTimeout(platformIdle);
  if (platformBusy === on) { if (on) armIdle(); return; }
  platformBusy = on;
  if (on) turnStarted = Date.now(); else if (turnStarted) turnFinished(lastReplyText());
  document.body.classList.toggle('busy', on || !!controller);
  sendBtn.title = on ? 'Stop (Esc)' : 'Send (Enter)';
  if (on) { setStatus('busy', 'Working…'); armIdle(); } else { checkKey(); platformFill = null; }
  updateSend();
}
// There is no explicit end-of-turn frame: Hermes sends typing while it works, so the
// turn counts as done after a quiet spell following a reply.
function armIdle() { clearTimeout(platformIdle); platformIdle = setTimeout(() => setPlatformBusy(false), 7000); }

function sendViaPlatform(content, pageSent) {
  const mid = 'm-' + crypto.randomUUID();
  if (pageSent) pendingPage.set(mid, pageSent);
  platformFill = addAssistant();
  currentOut = platformFill;  // tool cards for this turn land here
  setPlatformBusy(true);
  outrigger.chatSend(chatId, content, mid);
  q.focus();
}

/* ---------- Hermes's interactive prompts (Outrigger platform; prompts.js) ---------- */
// Where a prompt card goes: the reply bubble waiting for this turn, else a new one.
function promptHost() {
  let el = platformFill && platformFill.isConnected && !platformFill.dataset.filled ? platformFill : addAssistant();
  el.dataset.filled = '1';
  el.querySelector('.body').textContent = '';
  if (el !== platformFill) platformFill = null;
  return el.querySelector('.calls');
}
const prompts = createPrompts({
  host: promptHost,
  send: (chat, kind, id, value) => outrigger.chatAction(chat, kind, id, value),
  defaultChat: () => chatId,
  afterAnswer: chat => { if (!platformBusy && chat === chatId) setPlatformBusy(true); },
  focusComposer: () => $('q').focus(),
  onRendered: () => { toBottom(true); if (platformBusy) armIdle(); },
});
const PROMPT_RENDERERS = prompts.renderers;
const renderPrompt = (m, el) => prompts.render(m, el);
const promptResult = m => prompts.result(m);

/* ---------- / autocomplete (Hermes commands, Outrigger platform) ---------- */
let hermesCommands = [];  // from the plugin's build-time catalog (chat.commands)
let menuItems = [], menuSel = 0;
const cmdMenu = (() => {
  const m = document.createElement('div'); m.id = 'cmdMenu'; m.className = 'cmd-menu'; m.hidden = true;
  m.setAttribute('role', 'listbox'); form.prepend(m); return m;
})();
const menuOpen = () => !cmdMenu.hidden;
function hideMenu() { cmdMenu.hidden = true; menuItems = []; }
function updateMenu() {
  const v = q.value;
  if (!usePlatform() || !hermesCommands.length || !v.startsWith('/') || /\s/.test(v)) return hideMenu();
  const f = v.slice(1).toLowerCase();
  const starts = c => c.name.startsWith(f) || (c.aliases || []).some(a => a.startsWith(f));
  const has = c => c.name.includes(f) || (c.description || '').toLowerCase().includes(f);
  menuItems = [...hermesCommands.filter(starts), ...(f ? hermesCommands.filter(c => !starts(c) && has(c)) : [])].slice(0, 8);
  if (!menuItems.length) return hideMenu();
  menuSel = 0; renderMenu(); cmdMenu.hidden = false;
}
function renderMenu() {
  cmdMenu.innerHTML = '';
  menuItems.forEach((c, i) => {
    const row = document.createElement('div'); row.className = 'cmd-item' + (i === menuSel ? ' sel' : '');
    row.setAttribute('role', 'option');
    const name = document.createElement('span'); name.className = 'cmd-name'; name.textContent = '/' + c.name;
    const hint = document.createElement('span'); hint.className = 'cmd-hint'; hint.textContent = c.args_hint || '';
    const desc = document.createElement('div'); desc.className = 'cmd-desc'; desc.textContent = c.description || '';
    row.append(name, hint, desc);
    row.onmousedown = ev => { ev.preventDefault(); menuSel = i; chooseMenu(); };
    cmdMenu.append(row);
  });
}
function chooseMenu() {
  const c = menuItems[menuSel]; if (!c) return;
  q.value = '/' + c.name + (c.args_hint ? ' ' : '');
  hideMenu(); autosize(); q.focus();
}
// Returns true when the key was handled by the menu.
function menuKey(e) {
  if (!menuOpen()) return false;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault(); menuSel = (menuSel + (e.key === 'ArrowDown' ? 1 : -1) + menuItems.length) % menuItems.length; renderMenu(); return true;
  }
  if (e.key === 'Tab') { e.preventDefault(); chooseMenu(); return true; }
  if (e.key === 'Enter' && !e.shiftKey) {
    // A command typed in full is sent; otherwise Enter completes the selection.
    if (menuItems[menuSel] && q.value.slice(1).toLowerCase() === menuItems[menuSel].name) { hideMenu(); return false; }
    e.preventDefault(); chooseMenu(); return true;
  }
  if (e.key === 'Escape') { e.preventDefault(); hideMenu(); return true; }
  return false;
}

/* ---------- media from Hermes (images, files) ---------- */
function renderMedia(m, restoring = false) {
  const el = !restoring && platformFill && platformFill.isConnected && !platformFill.dataset.filled ? platformFill : addAssistant();
  el.dataset.filled = '1';
  if (el !== platformFill) platformFill = null;
  const body = el.querySelector('.body'); body.textContent = '';
  if (m.caption) { const c = document.createElement('p'); c.textContent = m.caption; body.append(c); }
  let href = '';
  if (m.data) {
    try {
      const bytes = Uint8Array.from(atob(m.data), ch => ch.charCodeAt(0));
      href = URL.createObjectURL(new Blob([bytes], { type: m.mime || 'application/octet-stream' }));
    } catch { href = ''; }
  } else if (/^https?:\/\//.test(m.url || '')) href = m.url;
  if (m.kind === 'image' && href) {
    const img = document.createElement('img'); img.src = href; img.alt = m.name || 'image'; img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer'; body.append(img);
  } else {
    const a = document.createElement('a'); a.className = 'media-file';
    a.textContent = '📎 ' + (m.name || 'file') + (href ? '' : ' (not kept after closing the panel)');
    if (href) { a.href = href; if (m.data) a.download = m.name || 'file'; else { a.target = '_blank'; a.rel = 'noopener noreferrer'; } }
    body.append(a);
  }
  toBottom();
}

/* ---------- conversation memory (chrome.storage.session: memory only) ---------- */
let transcript = [];   // [{ role: 'user'|'assistant'|'media', text?, tag?, mid?, … }]
let storeKey = null, saveTimer = 0;
function remember(entry) {
  if (entry.mid) {
    const i = transcript.findIndex(t => t.mid === entry.mid);
    if (i >= 0) { transcript[i] = entry; persist(); return; }
  }
  transcript.push(entry); persist();
}
function persist() { clearTimeout(saveTimer); saveTimer = setTimeout(save, 300); }
async function save() {
  if (!storeKey) return;
  try {
    await chrome.storage.session.set({ [storeKey]: { v: 1, chatId, sessionId, transcript: transcript.slice(-200),
      redactor: redactor.exportState(), grants: [...grants], lastSentPage } });
  } catch (e) { console.warn('could not keep the conversation', e); }
}
function forget() { if (storeKey) chrome.storage.session.remove(storeKey).catch(() => {}); }
async function restore() {
  let s = null;
  try { s = (await chrome.storage.session.get(storeKey))[storeKey]; } catch {}
  if (!s || s.v !== 1 || !Array.isArray(s.transcript) || !s.transcript.length) return;
  chatId = s.chatId || chatId; sessionId = s.sessionId || sessionId;
  redactor.importState(s.redactor); grants = new Set(s.grants || []); lastSentPage = s.lastSentPage || null;
  transcript = s.transcript;
  for (const t of transcript) {
    if (t.role === 'user') addUser(t.text, t.tag);
    else if (t.role === 'assistant') { const el = addAssistant(); el.dataset.filled = '1'; renderInto(el, t.text, false); addTools(el, t.text, false); }
    else if (t.role === 'media') renderMedia(t, true);
  }
  // Point the connection at the restored conversation; replies that came while the
  // panel was closed are delivered from the plugin's outbox on attach.
  if (!usingToken) outrigger.bind(sessionId);
  if (outrigger.attached && outrigger.platformAvailable) outrigger.chatAttach(chatId);
}
chrome.windows.getCurrent().then(w => { storeKey = 'conv-' + w.id; restore().then(takePendingAsk); }).catch(() => {});

/* ---------- right-click "Ask Hermes" (proposal 4; background.js stores the item) ---------- */
async function takePendingAsk() {
  let a = null;
  try { a = (await chrome.storage.session.get('pendingAsk')).pendingAsk; } catch {}
  if (!a || Date.now() - a.ts > 60000) return;
  const w = await chrome.windows.getCurrent().catch(() => null);
  if (w && a.windowId !== w.id) return;
  await chrome.storage.session.remove('pendingAsk').catch(() => {});
  const quote = s => String(s).trim().split('\n').map(l => '> ' + l).join('\n');
  q.value = a.kind === 'selection' ? `About this selection:\n${quote(a.text).slice(0, 4000)}\n\n`
    : a.kind === 'link' ? `About this link: ${a.url}\n`
    : a.kind === 'image' ? `About this image: ${a.url}\n`
    : 'About this page: ';
  autosize(); q.focus(); q.setSelectionRange(q.value.length, q.value.length);
}
chrome.storage.onChanged.addListener((c, area) => { if (area === 'session' && c.pendingAsk?.newValue) takePendingAsk(); });

const isStatusText = t => typeof t === 'string' && t.length <= 120 && !t.includes('\n') &&
  /^\p{Extended_Pictographic}/u.test(t.trim());

function onChatFrame(m) {
  // The open note's own chat (a // command's turn): prompts go to the Note view, the
  // summary to its result bar.
  if (m.chat_id && NB.isNoteChat(m.chat_id)) {
    if (PROMPT_RENDERERS[m.type]) { renderPrompt(m, $('notePrompts')); return; }
    if (m.type === 'chat.action_result') { promptResult(m); return; }
    NB.onChat(m); return;
  }
  if (m.type === 'error') {
    if (!platformBusy) return;
    const el = platformFill || addAssistant();
    el.classList.add('err'); el.querySelector('.body').textContent = m.message || m.code;
    platformFill = null; setPlatformBusy(false);
    return;
  }
  if (m.type === 'chat.commands') { hermesCommands = Array.isArray(m.commands) ? m.commands : []; return; }
  if (m.chat_id !== chatId) return;  // other chats (e.g. home) are not shown yet
  if (m.type === 'chat.media') { renderMedia(m); remember({ role: 'media', mid: m.message_id, kind: m.kind, name: m.name, url: m.url, caption: m.caption }); if (platformBusy) armIdle(); return; }
  if (m.type === 'chat.accepted') {
    const p = pendingPage.get(m.client_msg_id);
    if (p) { lastSentPage = p; pendingPage.delete(m.client_msg_id); }
    return;
  }
  if (PROMPT_RENDERERS[m.type]) { renderPrompt(m); return; }
  if (m.type === 'chat.action_result') { promptResult(m); return; }
  if (m.type === 'chat.typing') { if (platformBusy) armIdle(); else setPlatformBusy(true); return; }
  if (m.type === 'chat.message' || m.type === 'chat.edit') {
    let entry = platformMsgs.get(m.message_id);
    // Hermes's mid-turn status sends ("🛶 outrigger_call...", "🧠 … recalled 1 memory") carry no
    // public marker on plugin platforms, so a short one-line emoji-led message during a turn
    // is shown as a muted status line in the turn's latest bubble instead of a bubble of its own.
    const statusHost = platformFill?.isConnected ? platformFill : [...log.querySelectorAll('.msg.assistant')].pop();
    if ((!entry && isStatusText(m.text) && platformBusy && statusHost) || entry?.status) {
      if (!entry) {
        const line = document.createElement('div'); line.className = 'status-line';
        statusHost.querySelector('.calls').appendChild(line);
        entry = { el: line, status: true, text: '' };
        platformMsgs.set(m.message_id, entry);
      }
      entry.text = m.text || ''; entry.el.textContent = entry.text;
      if (platformBusy) armIdle();
      toBottom();
      return;
    }
    if (!entry) {
      // The first reply of a turn fills the waiting bubble; later ones get their own.
      const el = platformFill && platformFill.isConnected && !platformFill.dataset.filled ? platformFill : addAssistant();
      el.dataset.filled = '1';
      entry = { el, text: '' };
      platformMsgs.set(m.message_id, entry);
      if (el !== platformFill) platformFill = null;
    }
    entry.text = m.text || '';
    const streaming = m.type === 'chat.edit' && !m.final;
    renderInto(entry.el, entry.text || '…', streaming);
    if (!streaming) { addTools(entry.el, entry.text, false); remember({ role: 'assistant', text: entry.text, mid: m.message_id }); }
    if (platformBusy) armIdle();
  }
}

/* ---------- send ---------- */
async function send() {
  const text = q.value.trim(); if (!text || controller) return;
  q.value = ''; autosize(); lastQuestion = text;
  const { endpoint = DEFAULT_ENDPOINT, key = '' } = await chrome.storage.local.get(['endpoint', 'key']);
  if (!key) {
    const m = addAssistant(); m.classList.add('err');
    m.querySelector('.body').innerHTML = 'No API key set. <a href="#" id="openOpts">Open settings</a> and paste your <code>API_SERVER_KEY</code>.';
    m.querySelector('#openOpts').onclick = e => { e.preventDefault(); chrome.runtime.openOptionsPage(); };
    q.value = text; autosize(); return;
  }

  // /note [query]: open a note from the Hermes host (handled here, not by Hermes).
  const noteCmd = text.match(/^\/note(?:\s+(.*))?$/);
  if (noteCmd) { showView('note'); NB.openPicker(noteCmd[1] || ''); return; }
  // Decide platform vs Chat Completions only once the connection has had a moment.
  if (platformPref && outrigger.state === 'connecting') await outrigger.ready(2000);
  let content = text, tag = '', pageSent = null;
  // Slash commands go to Hermes as typed (no page attached), through the platform.
  const isCommand = text.startsWith('/') && usePlatform();
  // With browser tools attached, Hermes already sees the active tab (title, URL) and reads
  // it with get_page/snapshot when it needs to, so only a selection is attached. Without
  // them (tools off or offline) the page is attached as before, once per conversation.
  const toolsAttached = outrigger.attached;
  if (toolsAttached && !isCommand) {
    const p = await grab();
    const newSel = p.sel && !(lastSentPage && lastSentPage.url === p.url && lastSentPage.sel === p.sel);
    if (newSel) {
      content = `[Selected text on ${p.title || p.url}]\n${p.sel.slice(0, MAX)}\n\n[Question]\n${text}`;
      tag = '＋ selection';
      pageSent = { url: p.url, textHash: lastSentPage?.url === p.url ? lastSentPage.textHash : '', sel: p.sel };
    }
  } else if (!isCommand) {
    const p = await grab();
    const pageText = (p.text || '').slice(0, MAX);
    const textHash = await sha256(pageText);
    const samePage = lastSentPage && lastSentPage.url === p.url && lastSentPage.textHash === textHash;
    const newSel = p.sel && !(lastSentPage && lastSentPage.url === p.url && lastSentPage.sel === p.sel);
    let ctx = `[Page: ${p.title}]\n[URL: ${p.url}]\n`;
    if (newSel) ctx += `[Selected text]\n${p.sel}\n`;
    if (samePage) {
      ctx += '[Page text unchanged; it was attached earlier in this conversation]\n';
    } else {
      if (pageText) ctx += `[Page text${p.text.length > MAX ? ' (truncated)' : ''}]\n${pageText}\n`;
      if (p.err) ctx += `[Could not read page text: ${p.err}]\n`;
    }
    content = ctx + '\n[Question]\n' + text;
    tag = samePage ? (newSel ? '＋ selection · page already sent' : '· page already sent')
        : p.sel ? '＋ page & selection' : pageText ? '＋ page' : '⚠ page unreadable';
    pageSent = { url: p.url, textHash, sel: p.sel || (samePage ? lastSentPage.sel : '') };
  }
  // Redact personal data (per the tab's site setting) before it leaves the browser.
  const pageUrl = (await tab())?.url || '';
  const red = await redactor.redact(content, { url: pageUrl });
  content = red.text;
  addUser(text, tag, red.found);
  remember({ role: 'user', text, tag: tag + (red.found.length ? (tag ? ' · ' : '') + `🛡 ${red.found.length} redacted` : '') });
  if (usePlatform()) return sendViaPlatform(content, pageSent);
  if (/^otr_/.test(key)) {  // client tokens can only chat through the Outrigger platform
    const m = addAssistant(); m.classList.add('err');
    m.querySelector('.body').textContent = 'Chatting with an Outrigger token needs the Outrigger platform, which is not available right now (gateway offline, plugin platform off, or "Chat through the Outrigger platform" unchecked in settings).';
    return;
  }

  const out = addAssistant(); let acc = '', raf = 0;
  currentOut = out;
  controller = new AbortController(); setBusy(true); turnStarted = Date.now();
  // Hermes fixes a session's tools when it starts: attach before the first message.
  if (outrigger.state === 'connecting') await outrigger.ready(2000);
  const paint = () => { raf = 0; renderInto(out, acc, true); };
  try {
    const r = await fetch(endpoint.replace(/\/$/, '') + '/v1/chat/completions', {
      method: 'POST', signal: controller.signal,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key, 'X-Hermes-Session-Id': sessionId },
      // History lives in the Hermes session; send only this turn.
      body: JSON.stringify({ model: 'hermes-agent', stream: true, messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content }] })
    });
    if (!r.ok) throw new Error(r.status === 401 ? '401 Unauthorized — check the API key in settings.' : r.status + ' ' + (await r.text()).slice(0, 300));
    // Hermes accepted the turn, so the page is now in its history.
    if (pageSent) lastSentPage = pageSent;
    setStatus('busy', 'Responding…');
    const rd = r.body.getReader(), dec = new TextDecoder(); let buf = '';
    for (;;) {
      const { done, value } = await rd.read(); if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim(); if (data === '[DONE]') continue;
        try { const d = JSON.parse(data).choices?.[0]?.delta?.content; if (d) { acc += d; if (!raf) raf = requestAnimationFrame(paint); } } catch {}
      }
    }
    cancelAnimationFrame(raf); renderInto(out, acc || '_(empty response)_', false);
    if (acc) remember({ role: 'assistant', text: acc });
    turnFinished(acc);
    addTools(out, acc, false);
  } catch (e) {
    cancelAnimationFrame(raf);
    if (e.name === 'AbortError') {
      renderInto(out, acc, false);
      out.querySelector('.body').insertAdjacentHTML('beforeend', '<div class="stopped">Stopped</div>');
      addTools(out, acc, !acc);
    } else {
      out.classList.add('err');
      const msg = /Failed to fetch|NetworkError/.test(e.message) ? `Can't reach Hermes at ${endpoint}. Is the gateway running?` : e.message;
      out.querySelector('.body').textContent = msg;
      addTools(out, '', true);
    }
  } finally {
    controller = null; currentOut = null; setBusy(false); q.focus();
  }
}
