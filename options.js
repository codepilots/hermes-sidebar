const $ = id => document.getElementById(id);
const e = $('endpoint'), k = $('key'), st = $('st'), bt = $('browserTools'), ra = $('reviewerAuto'), pc = $('platformChat'),
  nd = $('notifyDone'), ss = $('shareSessions'), pt = $('personalTools'), rd = $('redact'), cats = $('redactCats'), skip = $('redactSkip');
const say = (t, cls = '') => { st.textContent = t; st.className = cls; };

/* ---------- sections ---------- */
const SECTIONS = [...document.querySelectorAll('#nav a')].map(a => a.dataset.sec);
function show(sec) {
  if (!SECTIONS.includes(sec)) sec = SECTIONS[0];
  document.querySelectorAll('.sec').forEach(s => s.classList.toggle('active', s.id === sec));
  document.querySelectorAll('#nav a').forEach(a => {
    const on = a.dataset.sec === sec;
    a.classList.toggle('active', on);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
}
addEventListener('hashchange', () => show(location.hash.slice(1)));
show(location.hash.slice(1));

/* ---------- load ---------- */
// Category list and defaults come from redactor.js (PII_CATEGORIES).
for (const [id, c] of Object.entries(PII_CATEGORIES)) {
  const l = document.createElement('label');
  const cb = document.createElement('input'); cb.type = 'checkbox'; cb.dataset.cat = id; cb.checked = c.default;
  l.append(cb, document.createTextNode(c.label)); cats.append(l);
}
const syncCats = () => $('redactSub').classList.toggle('off', !rd.checked);

chrome.storage.local.get(['endpoint', 'key', 'browserTools', 'reviewerAuto', 'redact', 'redactCats', 'redactSkip', 'platformChat', 'notifyDone', 'shareSessions']).then(v => {
  e.value = v.endpoint || 'http://127.0.0.1:8642'; k.value = v.key || '';
  pc.checked = v.platformChat !== false; nd.checked = v.notifyDone !== false; ss.checked = v.shareSessions === true;
  bt.checked = v.browserTools !== false; ra.checked = v.reviewerAuto !== false;
  rd.checked = v.redact !== false;
  cats.querySelectorAll('input').forEach(cb => { if (v.redactCats && cb.dataset.cat in v.redactCats) cb.checked = !!v.redactCats[cb.dataset.cat]; });
  skip.value = (v.redactSkip || []).join('\n');
  syncCats();
});

/* ---------- save on change ---------- */
let savedTimer;
function flash() {
  const el = $('saved'); el.textContent = 'Saved ✓'; el.classList.add('show');
  clearTimeout(savedTimer); savedTimer = setTimeout(() => el.classList.remove('show'), 1500);
}
async function save() {
  await chrome.storage.local.set({
    endpoint: e.value.trim().replace(/\/$/, '') || 'http://127.0.0.1:8642', key: k.value.trim(),
    browserTools: bt.checked, reviewerAuto: ra.checked, platformChat: pc.checked, notifyDone: nd.checked, shareSessions: ss.checked,
    redact: rd.checked,
    redactCats: Object.fromEntries([...cats.querySelectorAll('input')].map(cb => [cb.dataset.cat, cb.checked])),
    redactSkip: skip.value.split(/\s+/).map(h => h.trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '').toLowerCase()).filter(Boolean),
  });
  flash();
}
// Checkboxes save at once; text fields when you leave them (or press Enter in a one-line field).
[bt, ra, pc, nd, ss, rd].forEach(i => i.addEventListener('change', save));
cats.addEventListener('change', save);
rd.addEventListener('change', syncCats);
[e, k, skip].forEach(i => i.addEventListener('change', save));
[e, k].forEach(i => i.addEventListener('keydown', ev => { if (ev.key === 'Enter') i.blur(); }));

// History and bookmarks are optional permissions: requested (or removed) right here, on the
// user's click; the panel offers the tools only while they are granted.
const PERSONAL = { permissions: ['history', 'bookmarks'] };
chrome.permissions.contains(PERSONAL).then(has => { pt.checked = has; });
pt.onchange = async () => {
  const ok = pt.checked ? await chrome.permissions.request(PERSONAL) : await chrome.permissions.remove(PERSONAL);
  if (!ok) pt.checked = !pt.checked;
  await chrome.storage.local.set({ personalToolsChanged: Date.now() });  // the panel re-offers its tools
  if (ok) flash();
};

$('reveal').onclick = () => { k.type = k.type === 'password' ? 'text' : 'password'; };

/* ---------- test connection ---------- */
// Everything the sidebar needs goes over the outrigger WebSocket, so test that: it works
// for the API key and paired tokens alike, and through a tunnel that exposes only
// /v1/outrigger/ws (docs/remote-access.md in hermes-outrigger).
function testWS(base, key) {
  return new Promise(resolve => {
    let ws;
    try { ws = new WebSocket(base.replace(/^http/, 'ws') + '/v1/outrigger/ws', ['hermes-outrigger.v1', 'bearer.' + key]); }
    catch { return resolve({ ok: false, msg: "That address doesn't look right" }); }
    const t = setTimeout(() => { ws.close(); resolve({ ok: false, msg: 'No answer from the gateway' }); }, 6000);
    ws.onopen = () => ws.send(JSON.stringify({ type: 'hello', protocol: 2, client: { name: 'hermes-sidebar-test' }, tools: [], capabilities: ['chat'],
      ...(ss.checked ? { share: true } : {}) }));
    ws.onmessage = ev => {
      clearTimeout(t); ws.close();
      try { const m = JSON.parse(ev.data);
        if (m.type !== 'welcome') return resolve({ ok: false, msg: m.message || 'Refused' });
        resolve({ ok: true, platform: !!m.platform?.available, principal: m.principal, features: m.features, warnings: m.warnings || [] });
      } catch { resolve({ ok: false, msg: 'Unexpected reply' }); }
    };
    ws.onclose = ev => {
      clearTimeout(t);
      if (ev.code !== 1006) return resolve({ ok: false, msg: 'Closed by the gateway' });
      // The browser hides the HTTP status of a refused WebSocket: say what it can be.
      const remote = !/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/.test(base);
      resolve({ ok: false, msg: remote && !/^otr_/.test(key)
        ? 'Refused or unreachable. Remotely, use a paired token (the API key only works on the Hermes machine).'
        : 'Refused or unreachable: check the address, the key or token, and that the outrigger plugin is enabled.' });
    };
  });
}

$('test').onclick = async () => {
  await save();
  const base = e.value.trim().replace(/\/$/, ''), key = k.value.trim();
  if (!key) return say('Add an API key or token first', 'bad');
  say('Testing…');
  const r = await testWS(base, key);
  if (!r.ok) return say(r.msg, 'bad');
  say((/^otr_/.test(key) ? 'Connected with token ✓' : 'Connected ✓') + (r.platform ? '' : ' (Outrigger platform off: chat uses Chat Completions)'), 'ok');
  showCred(r);
};

// Proposal 33: what this credential can do (from the gateway's welcome).
function showCred(r) {
  const box = $('cred'); box.replaceChildren();
  const row = (k, v) => { const a = document.createElement('div'), b = document.createElement('div'); a.textContent = k; b.textContent = v; box.append(a, b); };
  const p = r.principal;
  if (!p) { row('Gateway', 'older than this sidebar: restart it to see what this key can do'); box.hidden = false; return; }
  row('Signed in as', p.kind === 'owner' ? 'you (API key)' : `token ${p.token_id} · user ${p.user_id}${p.label ? ' · ' + p.label : ''}`);
  row('Admin', p.admin ? 'yes: all slash commands and the full toolset' : 'no: limited slash commands');
  row('Tools in chat', p.toolsets === 'full' ? 'full Hermes toolset' : p.toolsets);
  row('Can share with your other sessions', p.can_share ? 'yes' : 'no (needs the API key or an admin token)');
  for (const w of r.warnings || []) { const d = document.createElement('div'); d.className = 'warn'; d.textContent = '⚠ ' + w; box.append(d); }
  box.hidden = false;
}

// Proposal 33: redeem a one-time pairing code for a token; the token goes straight into settings.
$('pairBtn').onclick = async () => {
  const code = $('pairCode').value.trim(), base = e.value.trim().replace(/\/$/, '') || 'http://127.0.0.1:8642';
  if (!/^[A-Za-z0-9]{4}[- ]?[A-Za-z0-9]{4}$/.test(code)) return say('Enter the 8-character code, e.g. ABCD-EFGH', 'bad');
  say('Pairing…');
  let r, body = {};
  try {
    r = await fetch(base + '/v1/outrigger/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) });
    body = await r.json().catch(() => ({}));
  } catch { return say('Gateway unreachable (or too old for pairing codes: restart it)', 'bad'); }
  if (r.status === 404) return say('This gateway has no pairing endpoint yet: restart it after updating the plugin', 'bad');
  if (!r.ok || !body.token) return say(body.message || body.error || `Refused (${r.status})`, 'bad');
  k.value = body.token; $('pairCode').value = '';
  await save();
  say(`Paired ✓ token ${body.token_id} for ${body.user_id}${body.admin ? ' (admin)' : ''}`, 'ok');
  showCred(await testWS(base, body.token));
};

/* ---------- about ---------- */
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
const link = (url, text) => { const a = el('a', '', text); a.href = url; a.target = '_blank'; a.rel = 'noopener noreferrer'; return a; };

const version = chrome.runtime.getManifest().version;
$('version').textContent = 'Version ' + version;
$('aboutVersion').textContent = 'v' + version;
$('hermesLink').textContent = PROJECT.hermes.label; $('hermesLink').href = PROJECT.hermes.url;
$('projLicense').textContent = PROJECT.license + ' licence';
$('projCopyright').textContent = PROJECT.copyright;
$('projLicenceBtn').onclick = () => openLicence(PROJECT.name, 'LICENSE');
for (const r of PROJECT.repos) {
  const row = el('span', 'repo'); row.append(link(r.url, r.url.replace(/^https:\/\//, '')), el('small', '', ' — ' + r.what));
  $('repos').append(row);
}

for (const c of CREDITS) {
  const card = el('div', 'credit');
  const name = el('div', 'c-name'); name.append(link(c.url, c.name), el('span', 'c-ver', c.version));
  const lic = el('div', 'c-lic');
  lic.append(el('span', 'badge', c.license.split(' ')[0]));
  const btn = el('button', 'link', 'Licence'); btn.onclick = () => openLicence(c.name, c.file);
  lic.append(btn);
  card.append(name, lic, el('div', 'c-use', c.use), el('div', 'c-legal', c.copyright + ' · ' + c.license));
  $('credits').append(card);
}

async function openLicence(title, file) {
  $('licenceTitle').textContent = title + ' — licence';
  $('licenceText').textContent = 'Loading…';
  $('licence').showModal();
  try { $('licenceText').textContent = await (await fetch(chrome.runtime.getURL(file))).text(); }
  catch { $('licenceText').textContent = `Could not load ${file}.`; }
}
$('licenceClose').onclick = () => $('licence').close();
$('licence').addEventListener('click', ev => { if (ev.target === $('licence')) $('licence').close(); });

/* ---------- skills (skills.js) ---------- */
{
  const list = $('skillList'), edit = $('skillEdit'), sst = $('skillSt');
  const nm = $('skillName'), ds = $('skillDesc'), bd = $('skillBody');
  const ssay = (t, cls = '') => { sst.textContent = t; sst.className = cls; };
  const btn = (text, fn) => { const b = document.createElement('button'); b.className = 'btn'; b.textContent = text; b.onclick = fn; return b; };

  let editing = null;  // the stored skill being edited: its tools and sites are kept
  function open(s) {
    editing = s;
    nm.value = s?.name || ''; ds.value = s?.description || ''; bd.value = s?.body || '';
    showTools(s);
    edit.hidden = false; ssay(''); (s ? bd : nm).focus();
  }

  // Editable tools: one collapsible block per tool (name, timeout, description, parameters, code).
  const field = (labelText, input) => {
    const w = document.createElement('div'); w.className = 'tfield';
    const l = document.createElement('label'); l.textContent = labelText;
    const r = document.createElement('div'); r.className = 'row'; r.append(input);
    w.append(l, r); return w;
  };
  function toolBlock(t, open = false) {
    const d = document.createElement('details'); d.className = 'tool'; d.open = open;
    const sum = document.createElement('summary');
    const nameIn = document.createElement('input'); nameIn.className = 't-name'; nameIn.value = t.name || ''; nameIn.placeholder = 'ask';
    const toIn = document.createElement('input'); toIn.className = 't-timeout'; toIn.type = 'number'; toIn.min = 5; toIn.max = 300; toIn.value = t.timeout_s || 120;
    const descIn = document.createElement('input'); descIn.className = 't-desc'; descIn.value = t.description || ''; descIn.placeholder = 'What it does, in one line';
    const paramsIn = document.createElement('textarea'); paramsIn.className = 't-params params'; paramsIn.spellcheck = false;
    paramsIn.value = JSON.stringify(t.parameters || { type: 'object', properties: {} }, null, 2);
    const codeIn = document.createElement('textarea'); codeIn.className = 't-code code'; codeIn.spellcheck = false;
    codeIn.value = t.code || "// args holds the tool's arguments; return a JSON-able value.\nreturn document.title;";
    codeIn.addEventListener('keydown', ev => {   // Tab inserts two spaces instead of leaving the box
      if (ev.key !== 'Tab' || ev.shiftKey) return;
      ev.preventDefault(); codeIn.setRangeText('  ', codeIn.selectionStart, codeIn.selectionEnd, 'end');
    });
    const label = () => { sum.textContent = `${nm.value.trim() || 'skill'}.${nameIn.value.trim() || '…'}`;
      const sp = document.createElement('span'); sp.textContent = descIn.value; sum.append(sp); };
    [nameIn, descIn].forEach(i => i.addEventListener('input', label)); label();
    const grid = document.createElement('div'); grid.className = 'tgrid';
    grid.append(field('Tool name (a-z, 0-9, _)', nameIn), field('Timeout (s)', toIn));
    const foot = document.createElement('div'); foot.className = 'tfoot';
    foot.append(btn('Remove tool', () => { if (confirm('Remove this tool?')) d.remove(); }));
    d.append(sum, grid, field('Description', descIn), field('Parameters (JSON Schema)', paramsIn), field('Code', codeIn), foot);
    return d;
  }
  function showTools(s) {
    const box = $('skillTools'); box.replaceChildren();
    $('skillSites').value = (s?.sites || []).join(', ');
    for (const t of s?.tools || []) box.append(toolBlock(t));
  }
  // Read the tool blocks back; throws with a readable message on bad JSON.
  function collectTools() {
    return [...$('skillTools').querySelectorAll('details.tool')].map(d => {
      const name = d.querySelector('.t-name').value.trim();
      let parameters;
      try { parameters = JSON.parse(d.querySelector('.t-params').value || '{}'); }
      catch (err) { d.open = true; throw new Error(`Tool ${name || '(unnamed)'}: parameters are not valid JSON (${err.message})`); }
      return { name, description: d.querySelector('.t-desc').value.trim(), parameters,
               timeout_s: parseInt(d.querySelector('.t-timeout').value, 10) || 120, code: d.querySelector('.t-code').value };
    });
  }
  $('skillAddTool').onclick = () => $('skillTools').append(toolBlock({}, true));
  nm.addEventListener('input', () => $('skillTools').querySelectorAll('details.tool .t-name').forEach(i => i.dispatchEvent(new Event('input'))));

  async function render() {
    list.replaceChildren();
    for (const s of await skillStore.list()) {
      const row = document.createElement('div'); row.className = 'skill-item';
      const what = document.createElement('div'); what.className = 'what';
      const b = document.createElement('b'); b.textContent = s.name;
      const small = document.createElement('small');
      small.textContent = (s.description || 'No description') + ` · updated ${new Date(s.updated).toLocaleDateString()}`;
      what.append(b, small);
      if (s.tools?.length) {
        const chips = document.createElement('div'); chips.className = 'tool-chips';
        for (const t of s.tools) {
          const c = document.createElement('span'); c.className = 'tool-chip';
          c.textContent = `${s.name}.${t.name}`; c.title = t.description || '';
          chips.append(c);
        }
        const st = document.createElement('span'); st.className = 'tool-sites'; st.textContent = 'on ' + s.sites.join(', ');
        chips.append(st);
        what.append(chips);
      }
      const btns = document.createElement('div'); btns.className = 'btns';
      btns.append(
        btn('Edit', () => open(s)),
        btn('Export', () => {
          const a = document.createElement('a');
          a.href = URL.createObjectURL(new Blob([skillStore.toMarkdown(s)], { type: 'text/markdown' }));
          a.download = `${s.name}.SKILL.md`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
        }),
        btn('Delete', async () => { if (confirm(`Delete the skill "${s.name}"?`)) { await skillStore.remove(s.name); flash(); } }));
      row.append(what, btns);
      list.append(row);
    }
  }

  $('skillNew').onclick = () => open(null);
  $('skillCancel').onclick = () => { edit.hidden = true; };
  $('skillSave').onclick = async () => {
    try {
      const tools = collectTools();
      const sites = $('skillSites').value.split(/[\s,]+/).map(x => x.trim()).filter(Boolean);
      await skillStore.save({ name: nm.value, description: ds.value, body: bd.value, tools, sites });
      edit.hidden = true; flash();
    }
    catch (err) { ssay(err.message, 'bad'); }
  };
  $('skillImport').onclick = () => $('skillFile').click();
  $('skillFile').onchange = async ev => {
    const done = [], failed = [];
    for (const f of ev.target.files) {
      const parsed = skillStore.parseMarkdown(await f.text(), f.name.replace(/(\.SKILL)?\.md$/i, ''));
      try { await skillStore.save(parsed); done.push(parsed.name); } catch (err) { failed.push(`${f.name}: ${err.message}`); }
    }
    ev.target.value = '';
    if (failed.length) alert('Not imported:\n' + failed.join('\n'));
    if (done.length) flash();
  };
  chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local' && ch.skills) render(); });
  render();
}
