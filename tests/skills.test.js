const fs = require('fs'), vm = require('vm'), assert = require('assert');
let store = {};
const chrome = { storage: { local: {
  get: async k => (typeof k === 'string' ? { [k]: store[k] } : store),
  set: async o => { Object.assign(store, JSON.parse(JSON.stringify(o))); } } } };
const ctx = { chrome, console, structuredClone, URL };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync('browser-tools.js', 'utf8') + '\n' + fs.readFileSync('skills.js', 'utf8') +
  '\nthis.out = { skillStore, BROWSER_TOOLS, BROWSER_TOOL_POLICY, BROWSER_HANDLERS, TOOL_CLASS, NO_GRANT_CLASSES, TOOL_VERB, skillCardText };', ctx);
const o = ctx.out;
(async () => {
  assert.equal(o.BROWSER_TOOL_POLICY.skill_view, 'auto');
  assert.equal(o.BROWSER_TOOL_POLICY.skill_save, 'confirm');
  assert.ok(o.NO_GRANT_CLASSES.has('skills'));
  assert.equal(o.BROWSER_TOOLS.filter(t => t.name.startsWith('skill_')).length, 3);
  await assert.rejects(o.skillStore.save({ name: 'Bad Name', body: 'x' }));
  await assert.rejects(o.skillStore.save({ name: 'ok', body: '  ' }));
  const r = await o.BROWSER_HANDLERS.skill_save({ name: 'copilot-chat', description: 'Use when asking Copilot: "quotes"', body: '## Steps\n1. open' });
  assert.deepEqual(r, { saved: 'copilot-chat', replaced: false, chars: 16, tools: [], sites: [] });
  assert.equal((await o.BROWSER_HANDLERS.skill_save({ name: 'copilot-chat', description: 'd', body: 'b' })).replaced, true);
  await o.skillStore.save({ name: 'copilot-chat', description: 'Use when asking Copilot: "quotes"', body: '## Steps\n1. open' });
  const md = await o.BROWSER_HANDLERS.skill_view({ name: 'copilot-chat' });
  console.log(md);
  const back = o.skillStore.parseMarkdown(md);
  assert.equal(back.name, 'copilot-chat'); assert.equal(back.description, 'Use when asking Copilot: "quotes"'); assert.equal(back.body, '## Steps\n1. open');
  assert.equal(o.skillStore.parseMarkdown('just text', 'My Skill.md').name, 'my-skill-md');
  await assert.rejects(o.BROWSER_HANDLERS.skill_view({ name: 'nope' }), /Skills here: copilot-chat/);
  assert.deepEqual(await o.skillStore.index(), [{ name: 'copilot-chat', description: 'Use when asking Copilot: "quotes"' }]);
  assert.ok(o.skillCardText({ tool: 'skill_save', args: { name: 'a', description: 'b', body: 'c' } }).startsWith('a — b'));
  assert.deepEqual(await o.BROWSER_HANDLERS.skill_delete({ name: 'copilot-chat' }), { deleted: 'copilot-chat' });
  await assert.rejects(o.BROWSER_HANDLERS.skill_delete({ name: 'copilot-chat' }));
  console.log('ALL OK');
})().catch(e => { console.error(e); process.exit(1); });
