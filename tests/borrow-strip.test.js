// Proposal 34: the borrow strip and revoke (renderBorrowers / revokeBorrower from panel.js).
const fs = require('fs'), vm = require('vm'), assert = require('assert');
function el(tag) { return { tag, children: [], hidden: false, textContent: '', title: '', className: '',
  append(...c) { this.children.push(...c); }, replaceChildren() { this.children = []; } }; }
const strip = el('div');
const ctx = { borrowers: new Map(), grants: new Set(), $: id => strip, document: { createElement: el }, Date, setInterval: () => 0 };
vm.createContext(ctx);
const src = fs.readFileSync('panel.js', 'utf8');
const fn = src.slice(src.indexOf('// Proposal 34: who is borrowing'), src.indexOf('function borrowCard'));
vm.runInContext(fn + '\nthis.render = renderBorrowers; this.revoke = revokeBorrower;', ctx);
ctx.render(); assert.equal(strip.hidden, true);
ctx.borrowers.set('S1', { source: 'local', request: 'ask copilot', since: Date.now(), calls: 3, last: Date.now() - 120000 });
ctx.borrowers.set('S2', { source: 'api_server', request: '', since: Date.now(), calls: 0, last: 0 });
ctx.grants.add('b:S1|snip|abc|https://copilot.com'); ctx.grants.add('code|https://copilot.com'); ctx.grants.add('b:S2|code|https://x');
ctx.render();
assert.equal(strip.hidden, false);
assert.equal(strip.children[0].textContent, 'Borrowed by 2 sessions');
const row = strip.children[1];
assert.equal(row.children[0].textContent, 'local');
assert.equal(row.children[2].textContent, '3 calls · 2m ago');
row.children[3].onclick();   // Revoke S1
assert.ok(!ctx.borrowers.has('S1'));
assert.deepEqual([...ctx.grants].sort(), ['b:S2|code|https://x', 'code|https://copilot.com']);
assert.equal(strip.children[0].textContent, 'Borrowed by 1 session');
console.log('ALL OK');
