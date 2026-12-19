// copilot-chat.ask: the code of the browser-held copilot-chat skill's `ask` tool
// (proposal 28). Runs in a copilot.com tab as the body of `async (args) => { ... }`.
// args: { prompt: string, timeout_s?: integer (default 240), new_chat?: boolean }
// Returns { reply, code_blocks: [string], message_id, waited_ms }.
const sleep = ms => new Promise(r => setTimeout(r, ms));
const started = Date.now();
const timeout = Math.min(Math.max(args.timeout_s || 240, 10), 290) * 1000;
const replies = () => [...document.querySelectorAll('[data-testid="markdown-reply"]')];
const idOf = el => el.getAttribute('data-message-id') || '';
const busy = () =>
  [...document.querySelectorAll('button')].some(b => /stop/i.test(b.getAttribute('aria-label') || '')) ||
  !!document.querySelector('[data-testid="loading-message"] [aria-busy="true"]');

if (args.new_chat) {
  const nb = [...document.querySelectorAll('button, a')].find(b => /new chat|start new chat/i.test(b.getAttribute('aria-label') || b.textContent || ''));
  if (nb) { nb.click(); await sleep(1500); }
}
const box = document.querySelector('[role="textbox"]');
if (!box) throw new Error('Copilot textbox not found: is this a Copilot chat page, and are you signed in?');
// Long chats are virtualised (old replies leave the DOM), so detect the new reply by id, not count.
const seen = new Set(replies().map(idOf));

// Plain value setting doesn't register with Copilot's editor; execCommand insertText does.
box.focus();
document.execCommand('selectAll');
document.execCommand('insertText', false, String(args.prompt));
await sleep(400);
const send = [...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === 'Send');
if (!send) throw new Error('The Send button did not appear: typing did not register');
send.click();

// Wait for a new reply, then until it stops changing and Copilot is idle.
let last = null, same = 0, el = null;
while (Date.now() - started < timeout) {
  await sleep(1500);
  const fresh = replies().filter(r => !seen.has(idOf(r)));
  if (!fresh.length) continue;
  el = fresh[fresh.length - 1];
  const codes = [...el.querySelectorAll('span[id^="code-block-text-"]')].map(s => s.textContent);
  const snap = el.innerText + '\u0000' + codes.join('\u0000');
  if (snap === last && !busy()) { if (++same >= 1) break; } else same = 0;
  last = snap;
}
if (!el) throw new Error(`No reply from Copilot within ${Math.round(timeout / 1000)} s`);
const code_blocks = [...el.querySelectorAll('span[id^="code-block-text-"]')].map(s => s.textContent);
return {
  reply: el.innerText.trim(),
  code_blocks,
  message_id: idOf(el),
  finished: same >= 1,
  waited_ms: Date.now() - started,
};
