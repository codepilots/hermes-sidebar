// gemini-chat.ask: the code of the browser-held gemini-chat skill's `ask` tool.
// Runs in a gemini.google.com tab as the body of `async (args) => { ... }`.
// args: { prompt: string, timeout_s?: integer (default 240), new_chat?: boolean }
// Returns { reply, code_blocks: [string], finished, waited_ms }.
const sleep = ms => new Promise(r => setTimeout(r, ms));
const started = Date.now();
const timeout = Math.min(Math.max(args.timeout_s || 240, 10), 290) * 1000;
const responses = () => [...document.querySelectorAll('model-response')];
const busy = () => [...document.querySelectorAll('button')].some(b => /stop/i.test(b.getAttribute('aria-label') || ''));

if (args.new_chat) {
  const nb = [...document.querySelectorAll('a, button')].find(b => /^new chat$/i.test((b.getAttribute('aria-label') || b.textContent || '').trim()));
  if (nb) { nb.click(); await sleep(2000); }
}
const box = document.querySelector('.ql-editor[contenteditable="true"]') || document.querySelector('rich-textarea [contenteditable="true"]');
if (!box) throw new Error('Gemini prompt box not found: is this gemini.google.com, and are you signed in?');
// Remember the responses already on the page, so the new one is found even if older ones are re-rendered.
const seen = new Set(responses());

box.focus();
document.execCommand('selectAll');
document.execCommand('insertText', false, String(args.prompt));
await sleep(500);
const send = [...document.querySelectorAll('button')].find(b => /^send/i.test(b.getAttribute('aria-label') || ''));
if (!send) throw new Error('The Send button did not appear: typing did not register');
send.click();

let last = null, same = 0, el = null;
const read = r => {
  const mc = r.querySelector('message-content') || r;
  return { text: mc.innerText.trim(), codes: [...r.querySelectorAll('code-block code, pre code')].map(c => c.textContent) };
};
while (Date.now() - started < timeout) {
  await sleep(1500);
  const fresh = responses().filter(r => !seen.has(r));
  if (!fresh.length) continue;
  el = fresh[fresh.length - 1];
  const r = read(el);
  const snap = r.text + '\u0000' + r.codes.join('\u0000');
  if (snap === last && r.text && !busy()) { if (++same >= 1) break; } else same = 0;
  last = snap;
}
if (!el) throw new Error(`No reply from Gemini within ${Math.round(timeout / 1000)} s`);
const r = read(el);
return { reply: r.text, code_blocks: r.codes, finished: same >= 1, waited_ms: Date.now() - started };
