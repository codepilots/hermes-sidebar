# Hermes Sidebar

A Chromium side panel for asking Hermes (Sorrel) about the page you're reading.

## Install (unpacked)

1. Open `chrome://extensions`, turn on Developer mode.
2. Click "Load unpacked" and select this folder.
3. Open the extension's settings (Connection) and paste your Hermes `API_SERVER_KEY`, or a client token from `hermes outrigger pair --user <id>` (`otr_…`; chat then goes only through the Outrigger platform, as that user). The endpoint defaults to `http://127.0.0.1:8642`; a remote gateway works too (the Origin rule follows the endpoint).

## How it works

- Opens as a side panel (default shortcut Alt+H, or the toolbar button).
- There is no page switch: with browser tools attached, Hermes knows the active tab (title and URL) and reads it with `get_page` / `snapshot` when a question needs it. Text you have selected is sent with your question (once per selection).
  When browser tools are off or offline, the sidebar attaches the page itself, once per conversation: later questions about the same, unchanged page send only its title and URL (and any new selection); switching tabs, the page changing, or a new conversation sends it again.
- The API key is stored in `chrome.storage.local`.
- The service worker strips the `Origin` header on calls to the local gateway (HTTP and WebSocket), because the gateway rejects unknown origins with 403.
- Replies render as GitHub-flavoured Markdown (nested and task lists, tables with alignment, quotes, https images, syntax-highlighted code with a copy button) using vendored marked, DOMPurify and highlight.js (`vendor/`). Raw HTML in replies is shown as text, and output is sanitized.
- With the outrigger plugin's **Outrigger platform** (default), chat goes over the
  outrigger connection through Hermes's messaging pipeline, so Hermes slash
  commands work (`/model`, `/new`, `/help`, `/stop`…) and are sent as typed, without
  the page. Hermes's own progress messages show as muted status lines.
  Hermes's interactive prompts appear as cards: `/model` opens a model picker
  (provider, filter, model), `/reasoning` and similar show choice buttons, the
  `clarify` tool's questions get answer buttons (or checkboxes, plus "Other…"),
  and dangerous-command approvals show the full command with Hermes's own
  approve/deny options.
  Typing `/` opens an autocomplete menu of Hermes's commands (arrow keys, Tab or
  Enter to complete). Images and files Hermes sends (e.g. `/save md`) appear
  inline or as downloads.
- The conversation survives closing the panel: it is kept in memory for this
  browser session (`chrome.storage.session`, cleared when the browser closes),
  along with the redaction map, and replies that arrive while the panel is closed
  are shown when it reopens. "New conversation" clears it. Settings:
  "Chat through the Outrigger platform"; without it (or without the platform) the
  sidebar uses Chat Completions.
- Each conversation has its own Hermes session (`X-Hermes-Session-Id`); Hermes keeps the history, and "New conversation" starts a new session.

## Browser tools (outrigger)

With the [hermes-outrigger](../hermes-outrigger) gateway plugin enabled, the sidebar
attaches to its conversation's session and offers Hermes tools that run in this browser:

| Tool | What it does | Asks you first |
|---|---|---|
| `get_page` | title, URL, selection and visible text of a tab | no |
| `get_selection` | the selected text | no |
| `list_tabs` | tabs in this window | no |
| `snapshot` | outline of links, buttons, fields and headings with refs (`e14`), including shadow DOM | no |
| `scroll` | scroll by a screen, to top/bottom or to an element; reports lazy-loaded content | no |
| `wait_for` | wait for text or an element to appear or disappear | no |
| `fetch_as_user` | GET a URL on the tab's own site with your cookies, as text or JSON | no |
| `click` | click an element by ref or CSS selector | yes* |
| `fill` | set one field by ref or selector | yes* |
| `fill_form` | fill several fields and optionally submit, on one card | yes* |
| `open_url` | open an http(s) URL | yes* |
| `reveal` | give Hermes the real values behind chosen placeholders | yes, always |
| `highlight` | outline an element or highlight text to point something out | no |
| `switch_tab` / `close_tab` | bring a tab to the front / close a tab Hermes opened (in a "Hermes" tab group) | no |
| `screenshot` | capture the visible tab; Hermes looks at it with `vision_analyze` | yes (not redacted) |
| `dev_watch` | console messages, errors and failed requests for N seconds, optionally after a reload | yes |
| `search_history` / `search_bookmarks` | search your history / bookmarks (optional permissions, enable in settings) | yes, always |

### Notebook mode

With `notebook_roots` set in the outrigger plugin, the note button in the header
(or `/note <search>`) opens a Markdown note from the Hermes machine in an editor
(CodeMirror). Edits autosave to the file; changes made elsewhere (Obsidian, sync)
are merged in, with a conflict bar if the edits overlap. Type a line starting with
`//` (`//correct my spelling`, `//flesh this out`, `//find some relevant links`)
and press Enter at its end: Hermes removes the line, decides what it refers to,
and edits the note while the editor is paused. You then see its summary, the
changed lines highlighted, and **Undo Hermes's change**. Enter anywhere else in a
`//` line is an ordinary newline. Prompts Hermes raises meanwhile (approvals,
questions) appear in the Note view.

Select text and press **Ctrl+/** (or "Ask about selection") to give Hermes an
instruction about just those lines, without typing a `//` line. **Preview** shows
the note rendered, and **Open in tab** opens the same editor full width
(`notebook.html`). The tab and the panel stay in sync, and each shows Hermes's
prompts for the commands it started.

When others have the same note open (another of your windows, or a paired user
the outrigger plugin allows into that folder), their initials show in the note
bar. Their edits appear live ("Ann edited"), and a command they start shows as
"Hermes is working on Ann's request". Only they can stop it.

Right-click a selection, link, image or page and choose "Ask Hermes about…" to open
the panel with it filled in. A notification tells you when a reply that took over
20 s finishes while you are elsewhere (settings).
| `run_js` | run JavaScript in the page (via `chrome.debugger`) | yes, shows the code |

\* unless Hermes's reviewer approves it, or you allowed that kind of action on the site for this conversation.

Refs come from `snapshot` and are kept in the extension's isolated world, so the
page cannot read or forge them; a ref goes stale when its element is removed.
`fetch_as_user` refuses other sites and redirects to them. See `docs/proposals.md`
for further integration ideas.

Calls show up inside Hermes's reply; approval cards show the exact code or arguments.
While attached, the active tab's title and URL are shared with Hermes as context
for each turn. Turn the whole feature off with "Let Hermes use this browser" in
settings. The panel header shows the current tab and one status dot: green when ready (hover for details), with a word or two when Hermes is working or browser tools are connecting or offline.

Gateway setup (once):

```
hermes plugins enable outrigger
hermes tools enable --platform api_server outrigger
systemctl --user restart hermes-gateway
```

### Personal data redaction

On by default (settings: "Hide personal data from Hermes"). Before anything leaves
the browser (your message, attached page text, every tool result, the tab title
and URL), email addresses, phone numbers, card and IBAN numbers, ID numbers, API
keys and tokens, people's names and personal form fields are replaced by
placeholders such as `⟦EMAIL_1⟧`. Detection uses `@arcjet/redact` and
`compromise` (vendored, local, no network) plus a few small detectors.

- Hermes's replies are shown with the real values put back (highlighted).
- Browser actions still work: `fill`, `fill_form`, `open_url` and `fetch_as_user`
  put the real value in on this device, and always ask first, because the value
  then goes to that site.
- If Hermes needs a real value for something outside the browser (an email, a
  file), it calls `reveal`; you tick which values to share on a card.
- "🛡 N redacted" on your message and on tool lines lists what was hidden.
- Per-category switches and a list of sites where nothing is redacted.
- Reserved example data is never hidden, because it is fake by definition:
  - `example.com`/`.org`/`.net` and their subdomains, plus the `.test`,
    `.invalid`, `.example` and `.localhost` TLDs;
  - documentation IP ranges;
  - Ofcom drama numbers (e.g. 07700 900xxx);
  - US 555-01xx numbers.

  Generated code or sample data keeps addresses like `you@example.com`. There are
  no per-tool or per-site exceptions beyond the list of sites you choose.
- When a tool result had values hidden, Hermes is told how many, so it checks any
  code or data it keeps for placeholders.

Best effort, not a guarantee: unusual formats and names can slip through (name
detection is English and heuristic), and Hermes's own server-side tools see pages
unredacted. `run_js` results are redacted, but code can transform values.

`wait_until` (proposal 29) waits inside the page until a JS expression is truthy,
or until it is also unchanged on two polls with `stable: true` (for streamed
replies). It saves a round trip per poll. It runs code, so it asks first, or
uses an "allow running code" grant for the site.

`run_js` attaches Chrome's debugger to the tab for the duration of the call, so
Chrome shows its "started debugging this browser" bar briefly. It cannot run on
`chrome://` pages or the Web Store, or while DevTools is attached to the tab.

### Skills in the browser

You can keep your own skills in the sidebar (settings → Skills). These are
how-tos such as "ask Copilot a question and read the reply". They're stored in
`chrome.storage.local`, so they stay with this browser and also work with a paired
`otr_` token, which has no file tools on the Hermes host.

- Hermes only sees each skill's name and description. They're listed under the
  client in the outrigger context block. When a task matches, Hermes loads the
  full text with `skill_view` (no prompt).
- Hermes can write skills as it learns: `skill_save` creates or replaces one and
  `skill_delete` removes one. Both always show a card with the full text. They
  have no per-site grant and no reviewer auto-approval, so a page can't plant a
  skill without you approving it.
- The format is the same as Hermes's `SKILL.md` (front matter `name` and
  `description`, then markdown). The settings page can create, edit, import
  and export skills.
- Skills can also ship their own tools (proposal 28). A skill lists `sites` (for
  example `copilot.com`) and `tools` (`name`, `description`, `parameters`, `code`).
  Each tool is offered to Hermes as `<skill>.<tool>`, for example
  `copilot-chat.ask`. Its code is the body of an async function that receives
  `args`, and it runs in a tab on one of the skill's sites (never anywhere
  else). You approve the code once, on the save card, which shows it in full.
  After that the tool runs without prompts, except when it would send a
  redacted value to the site. `examples/copilot-chat-ask.js` is a worked
  example.
- **Editing tools.** In settings → Skills → Edit you can edit the sites and each
  tool's name, timeout, description, parameters (JSON Schema) and code. You can
  also add and remove tools. Saving there is your own approval. Changes Hermes
  makes still come to you as an approval card.
- **Export bundles the tools.** The `.SKILL.md` file has the instructions, then a
  "Browser tools" section after an `<!-- outrigger-tools … -->` marker. For each
  tool there is a `json outrigger-tool` block (name, description, parameters,
  timeout) and a `js outrigger-tool-code` block with the code, so you can read,
  diff and edit it by hand. Import reads it back, as well as the older one-line
  `outrigger: {...}` front-matter form.
- Limits: 64 skills, names `a-z 0-9 -`, descriptions up to 200 characters,
  bodies up to 50,000 characters, 8 tools per skill and 40 in total. You need an outrigger plugin with skills
  support (`hello.skills` / `skills.update`).

### Sharing with your other Hermes sessions

Settings → Browser tools → "Let my other Hermes sessions use this browser". With
this on, your terminal, desktop app or API sessions on the same gateway can borrow
the sidebar's tools and skills (for example, "ask Copilot …" from the terminal).

- The first call from each session shows a card here: "Another Hermes session
  wants to use this browser". It includes what was asked. If the panel isn't
  focused, you also get a notification. After that the usual approvals apply.
  Grants made for one session stay with it.
- You need the API key or an admin token (`hermes outrigger pair --admin`). A
  paired user's token can't share. You also need `share_with_sessions: true` in
  the outrigger plugin settings.
- Borrowed calls show a "borrowed" tag on their activity line.
- A strip under the header lists the sessions you have allowed. Each shows the
  source, what it was asked, its call count and when it last called, and has a
  Revoke button. Revoking stops that session using the browser (it would have to
  ask again) and drops any approvals it earned. Turning sharing off clears the
  list.

### Pinned code, gateway notes and pairing codes

- **Pinned code (proposal 30).** Approval cards for `run_js` and `wait_until`
  have an extra button, "Allow this exact code". Hermes can then run the same
  code (compared by hash) on the same site, in the same conversation, without
  asking. Any change to the code asks again. An optional `label` names the
  snippet on the card.
- **Gateway notes (proposals 31-32).** The gateway's welcome message lists its
  features and any warnings. If the gateway lacks something the sidebar uses
  (skills, sharing, full results), the header shows "⚠ Gateway" with what is
  missing, so you know to restart it. Hermes also gets a `why` when it can't
  find a client.
- **Pairing codes (proposal 33).** Run
  `hermes outrigger pair --user <id> --code [--admin]` and enter the code under
  settings → Connection → Pair with a code. The sidebar receives its token
  directly, so no token passes through chat. Test connection now also shows
  what the credential can do: owner or token, admin, toolset, and whether it can
  share.

## Permissions

It requests `<all_urls>`, `tabs`, `scripting`, `storage`, `debugger` (for `run_js` and `dev_watch`), `contextMenus`, `tabGroups` and `notifications`; `history` and `bookmarks` are optional and only requested when you turn them on. It can read any page you ask about, including logged-in pages. Turn off browser tools in settings to stop Hermes reading pages and calling tools in the browser (the sidebar then attaches the current page to your questions instead).

## License

MIT. See LICENSE.

Bundled third-party code (in `vendor/`) keeps its own licence: marked (MIT),
DOMPurify (Apache-2.0, dual-licensed with MPL-2.0), highlight.js (BSD-3-Clause),
@arcjet/redact (Apache-2.0), compromise (MIT), CodeMirror 6 and Lezer (MIT) and
diff-match-patch (Apache-2.0). Each licence text ships as `vendor/LICENSE.*`, and
settings → About lists them with versions, copyright holders and the full texts
(`credits.js`; update it alongside `vendor/README.md` when a bundle is rebuilt).
