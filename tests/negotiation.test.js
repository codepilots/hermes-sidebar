// Proposals 30 and 32: snippet keys, and feature negotiation in outrigger.js.
const fs = require('fs'), vm = require('vm'), assert = require('assert');
const sent = [];
const ctx = { console, setTimeout, clearTimeout, JSON, WebSocket: { OPEN: 1 }, chrome: { runtime: { getManifest: () => ({ version: 't' }) } } };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync('outrigger.js', 'utf8') + '\nthis.Outrigger = Outrigger;', ctx);
(async () => {
  const o = new ctx.Outrigger({ tools: [] });
  o.ws = { readyState: 1, send: s => sent.push(JSON.parse(s)) };
  // legacy gateway: no features list -> skills.update is not sent, everything is "missing"
  o._onMessage({ type: 'welcome', client_id: 'c1' });
  assert.equal(o.has('skills'), false);
  assert.deepEqual([...o.missing()], ['skills', 'share', 'full_results']);
  o.setSkills([{ name: 'a' }]);
  assert.equal(sent.filter(m => m.type === 'skills.update').length, 0);
  o.setTools([{ name: 'x' }]);
  assert.equal(sent.filter(m => m.type === 'tools.update').length, 1);
  // current gateway
  o._onMessage({ type: 'welcome', client_id: 'c1', features: ['skills', 'share', 'full_results'] });
  assert.deepEqual([...o.missing()], []);
  o.setSkills([{ name: 'a' }]);
  assert.equal(sent.filter(m => m.type === 'skills.update').length, 1);

  // snippetKey (panel.js): same code + origin -> same key; any change -> different
  const src = fs.readFileSync('panel.js', 'utf8');
  const fn = src.slice(src.indexOf('const CODE_TOOLS'), src.indexOf('const hostOf'));
  const c2 = { TextEncoder, crypto: globalThis.crypto };
  vm.createContext(c2); vm.runInContext(fn + '\nthis.snippetKey = snippetKey;', c2);
  const k1 = await c2.snippetKey({ tool: 'run_js', args: { code: 'a()' } }, '', 'https://copilot.com');
  const k2 = await c2.snippetKey({ tool: 'run_js', args: { code: 'a()' } }, '', 'https://copilot.com');
  const k3 = await c2.snippetKey({ tool: 'run_js', args: { code: 'a() ' } }, '', 'https://copilot.com');
  const k4 = await c2.snippetKey({ tool: 'run_js', args: { code: 'a()' } }, '', 'https://evil.example');
  const k5 = await c2.snippetKey({ tool: 'run_js', args: { code: 'a()' } }, 'b:S2|', 'https://copilot.com');
  const k6 = await c2.snippetKey({ tool: 'click', args: {} }, '', 'https://copilot.com');
  assert.equal(k1, k2); assert.notEqual(k1, k3); assert.notEqual(k1, k4); assert.notEqual(k1, k5); assert.equal(k6, null);
  assert.ok(k1.startsWith('snip|'));
  console.log('ALL OK');
})().catch(e => { console.error(e); process.exit(1); });
