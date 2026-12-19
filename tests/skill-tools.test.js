const fs = require('fs'), vm = require('vm'), assert = require('assert');
let store = {};
const tabs = [{ id: 1, url: 'https://www.youtube.com/x', active: true }, { id: 2, url: 'https://copilot.com/chat/1', active: false }];
const chrome = { storage: { local: { get: async k => (typeof k === 'string' ? { [k]: store[k] } : store), set: async o => { Object.assign(store, JSON.parse(JSON.stringify(o))); } } },
  tabs: { get: async id => tabs.find(t => t.id === id), query: async q => q.active ? tabs.filter(t => t.active) : tabs } };
const ctx = { chrome, console, URL, setTimeout, JSON };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync('browser-tools.js', 'utf8') + '\n' + fs.readFileSync('skills.js', 'utf8') +
  '\nthis.out = { skillStore, BROWSER_HANDLERS, BROWSER_TOOLS, TOOL_CLASS, skillToolDecls, runSkillTool, skillCardText };', ctx);
const o = ctx.out;
const ran = [];
o.BROWSER_HANDLERS.run_js = async ({ code, tab }) => { ran.push({ tab }); return await vm.runInContext(code, vm.createContext({ setTimeout, JSON, Date, String, Promise, document: { n: 0 } })); };
(async () => {
  const ask = { name: 'ask', description: 'Ask Copilot', parameters: { type: 'object', properties: { prompt: { type: 'string' } }, required: ['prompt'] }, code: 'return "echo:" + args.prompt;' };
  await assert.rejects(o.skillStore.save({ name: 'c', body: 'x', tools: [ask] }), /sites/);
  await assert.rejects(o.skillStore.save({ name: 'c', body: 'x', sites: ['not a host'], tools: [ask] }), /host/);
  await assert.rejects(o.skillStore.save({ name: 'c', body: 'x', sites: ['copilot.com'], tools: [{ ...ask, name: 'Bad' }] }), /Tool names/);
  await assert.rejects(o.skillStore.save({ name: 'c', body: 'x', sites: ['copilot.com'], tools: [{ ...ask, parameters: { type: 'string' } }] }), /JSON Schema/);
  await o.skillStore.save({ name: 'copilot-chat', description: 'd', body: 'steps', sites: ['https://Copilot.com/'], tools: [ask] });
  const s = await o.skillStore.get('copilot-chat');
  assert.deepEqual(s.sites, ['copilot.com']); assert.equal(s.tools[0].timeout_s, 120);
  const decls = await o.skillToolDecls();
  assert.equal(decls[0].name, 'copilot-chat.ask'); assert.equal(decls[0].policy, 'auto'); assert.ok(decls[0].parameters.properties.tab);
  // runs on the copilot tab even though youtube is active
  assert.equal(await o.runSkillTool('copilot-chat.ask', { prompt: 'hi' }, {}), 'echo:hi');
  assert.equal(ran.at(-1).tab, 2);
  await assert.rejects(o.runSkillTool('copilot-chat.ask', { prompt: 'hi', tab: 1 }, {}), /not on copilot.com/);
  // round trip through SKILL.md keeps tools
  const md = o.skillStore.toMarkdown(s); const back = o.skillStore.parseMarkdown(md);
  assert.deepEqual(back.tools, s.tools); assert.deepEqual(back.sites, s.sites);
  assert.ok(md.includes('```js outrigger-tool-code\nreturn "echo:" + args.prompt;\n```'), 'code is readable in the export');
  assert.ok(md.includes('### copilot-chat.ask'));
  assert.equal(back.body.trim(), 'steps');
  // code containing a ``` fence still round-trips
  const fenced = { ...s, tools: [{ ...s.tools[0], code: 'const md = "```js\\nx\\n```";\nreturn md;' }] };
  assert.equal(o.skillStore.parseMarkdown(o.skillStore.toMarkdown(fenced)).tools[0].code, fenced.tools[0].code);
  // older one-line form still imports
  const legacy = `---\nname: old\ndescription: d\noutrigger: ${JSON.stringify({ sites: ['copilot.com'], tools: [ask] })}\n---\n\nbody`;
  const lg = o.skillStore.parseMarkdown(legacy);
  assert.equal(lg.tools[0].code, ask.code); assert.deepEqual(lg.sites, ['copilot.com']);
  // card shows code
  assert.ok(o.skillCardText({ tool: 'skill_save', args: { name: 'copilot-chat', description: 'd', body: 'b', sites: ['copilot.com'], tools: [ask] } }).includes('return "echo:"'));
  // saving without tools drops them; edit-preserve is the caller's job
  // wait_until: becomes truthy on 3rd poll; stable needs one more
  const r1 = await o.BROWSER_HANDLERS.wait_until({ js: '(document.n++, document.n >= 3 && "ok")', interval_ms: 200, timeout_s: 5 }, {});
  assert.equal(r1.met, true); assert.equal(r1.value, 'ok'); assert.equal(r1.polls, 3);
  const r2 = await o.BROWSER_HANDLERS.wait_until({ js: '(document.n++, document.n >= 3 && "ok")', interval_ms: 200, timeout_s: 5, stable: true }, {});
  assert.equal(r2.polls, 4);
  const r3 = await o.BROWSER_HANDLERS.wait_until({ js: 'false', interval_ms: 200, timeout_s: 1 }, {});
  assert.equal(r3.met, false);
  assert.equal(o.TOOL_CLASS.wait_until, 'code');
  console.log('ALL OK', o.BROWSER_TOOLS.length, 'tools');
})().catch(e => { console.error(e); process.exit(1); });
