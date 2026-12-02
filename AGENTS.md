# AGENTS.md — writing HTML for the 1C:Enterprise HTML Document Field

You are working on HTML that will be shown inside a 1C:Enterprise managed form's **HTML Document Field** (`Поле HTML-документа`). This field is not a modern browser. Treat it as an old, embedded WebKit (Windows: "V8WebKit") with a host bridge to BSL code, a fixed viewport, and no persistent storage.

This file tells you the rules. The machine-readable source of truth is:

- [`catalog/features.json`](catalog/features.json) — every feature we track, how to detect it, and the recommended fallback.
- [`profiles/*.json`](profiles/) — measured results per target (platform build, client, OS). Status per feature: `pass`, `fail`, `degraded`, `not-tested`, `blocked-by-host`.
- [`docs/reference.md`](docs/reference.md) — the engineering background and sources.

If this file and a profile disagree, the profile wins.

## 1. Pick a target profile

Ask the developer which platform build and client kind (thin, thick, web, mobile) the page is for. If they don't know, use the default profile and say so in your report. `node dist/cli.js profile list` shows what's available.

| Profile | Target | Provenance |
| --- | --- | --- |
| `win-x86-8.3.27.1508-thin` **(default)** | Windows, 8.3.27.1508, thin client, HTML **without** a doctype (1C adds HTML 4.0 Transitional → quirks) | **Measured** with the probe (automatic + manual click run). |
| `win-x86-8.3.27.1508-thin-standards` | Same client, HTML that starts with `<!doctype html>` (standards mode) | **Measured**. |
| `win-x64-8.3.25.1286-baseline` | Windows x64, 8.3.25.1286 | Transcribed from an older diagnostic run; many features `not-tested`. |

Other builds and clients (web client, thick client, Linux/macOS, mobile, 8.5 with WebView2) aren't measured yet. Don't assume they behave like 8.3.27. If you can run 1C, measure them with the probe ([docs/probe.md](docs/probe.md)).

## 2. How to treat each status

| Status | What you do |
| --- | --- |
| `pass` | Use it, within the `scope` the profile records (e.g. "presence only"). |
| `degraded` | Don't rely on the native behaviour; use the catalog `fallback`. |
| `fail` | Don't use it. Use the `fallback`. Guard any unavoidable access with `try/catch`. |
| `blocked-by-host` | Don't use it; the host prevents it. |
| `not-tested` (or missing from the profile) | If the catalog marks the feature `documented` (1C describes it), use it and verify in a real client. Otherwise **assume unsupported**. Use the fallback, or feature-detect at runtime *and* ship the fallback. For `js-syntax.*` there is no runtime detection: one unparseable construct kills the whole `<script>`, so avoid it. |

## 3. Hard rules (default profile)

<!-- BEGIN constraints:win-x86-8.3.27.1508-thin (hand-written; the generated status list below must agree with it) -->

**Document**
- HTML without a doctype gets `<!DOCTYPE html PUBLIC "-//W3C//DTD HTML 4.0 Transitional//EN">` from 1C, so it runs in **quirks mode** (BackCompat). `<!doctype html>` gives standards mode (CSS1Compat; use the `-standards` profile). Pick one deliberately and keep it. Layout differs between the two (see the table rule below).
- The document is `about:blank` with origin `null`. Relative URLs resolve against `e1c://filev/<infobase>`, so they don't reach your files. **Inline everything**: CSS, JS, images as `data:` URIs or inline SVG.

**JavaScript**
- ES2017-level syntax works: `let`/`const`, arrow functions, template literals, classes, destructuring, spread/rest, default params, `for...of`, `async`/`await`.
- **Not supported:** optional chaining `?.`, nullish coalescing `??`, ES modules (`<script type="module">`, `import`/`export`). One of these in a `<script>` stops the whole script. Use one classic inline script.
- Measured as working: `Promise`, `MutationObserver`, `XMLHttpRequest` (presence), `Object.assign`, `Array.from`, `Array.prototype.includes`, `NodeList.forEach`, `Element.closest`, `Intl`, `JSON`, `requestAnimationFrame`, `matchMedia`, `getComputedStyle`, `classList`, `dataset`, `querySelector(All)`, `insertAdjacentHTML`, `tbody.innerHTML`.
- **Missing:** `fetch`, `ResizeObserver`, `IntersectionObserver`, custom elements, `attachEvent`/`fireEvent`/`parentWindow`, `document.documentMode`. Get data from 1C through the bridge, not the network.

**Storage and state**
- `localStorage` and `sessionStorage` **throw** `SecurityError: The operation is insecure.`, and cookies don't stick. Don't touch them, not even in feature detection outside `try/catch`.
- Replacing the HTML gives a **fresh window**: page globals and `window.name` are gone. Keep any state that must survive a re-render in the **form** and pass it back in the next render.

**HTML and controls**
- `<input type="date">` becomes a text field. Use `type="text"` with an explicit format (e.g. `ДД.ММ.ГГГГ`), a placeholder, and validation.
- `type="number"` is recognised. Its editing, paste and decimal-separator behaviour is untested, so validate on the host.
- `<dialog>` is missing: use a positioned `div`. `<template>` and `<details>` work.

**CSS and layout**
- Working: Flexbox, Grid, `inline-block`, `box-sizing`, `calc()`, CSS custom properties, `@supports`, transforms, transitions, `position: sticky`/`fixed`, width media queries, `overflow:auto` containers.
- **Flex `gap` doesn't work.** Use margins (`.row > * + * { margin-left: 8px }`).
- **In quirks mode, table cells can't be restacked**: `td` keeps `display: table-cell` even when `table`, `tbody`, `tr` and `td` are all set to `display:block`. So a `@media` rule that turns a table layout into a column has no effect. In standards mode (`<!doctype html>`) both techniques work. For a responsive layout in quirks mode, use `div`s with flex/inline-block, or render a separate narrow layout and show one view at a time.
- Media queries evaluate against the **field** size, not the 1C window or the screen.
- Quirks mode: document scroll lives on `body.scrollTop`. Standards mode: on `documentElement`. Use `document.scrollingElement`, or better, your own scroll container.

<!-- END constraints:win-x86-8.3.27.1508-thin -->

### Status list (default profile)

<!-- BEGIN status:win-x86-8.3.27.1508-thin -->
_Generated from [`profiles/win-x86-8.3.27.1508-thin.json`](profiles/win-x86-8.3.27.1508-thin.json) by `onec-html docs build`; do not edit by hand. 18 fail, 1 degraded, 2 not-tested, 77 pass. Full table: [docs/profiles/win-x86-8.3.27.1508-thin.md](docs/profiles/win-x86-8.3.27.1508-thin.md)._

**Does not work:**
- `html.element.dialog` — <dialog> element. Instead: Positioned <div> overlay managed by your own script.
- `css.layout.flexGap` — gap on flex containers. Instead: Margins on children (e.g. .row > * + * { margin-left: 8px }).
- `css.table.cellDisplayBlock` — Stacking table cells by setting only td/th display:block. Instead: Also set table, tbody and tr to display:block (css.table.fullBlockReflow), or render a separate narrow layout (div list) and show one view at a time.
- `css.table.fullBlockReflow` — Stacking a table by setting table, tbody, tr and td all to display:block. Instead: Render a separate non-table narrow layout (div list) and show one view at a time.
- `js-api.fetch` — fetch(). Instead: Get data from the host via the bridge instead of the network.
- `js-api.resizeObserver` — ResizeObserver. Instead: window resize event plus explicit re-measure after host updates.
- `js-api.intersectionObserver` — IntersectionObserver
- `js-api.customElements` — Custom elements
- `js-syntax.optionalChaining` — Optional chaining (?.)
- `js-syntax.nullishCoalescing` — Nullish coalescing (??)
- `js-syntax.esModules` — <script type="module"> / import / export. Instead: One classic inline script; bundle to an IIFE.
- `storage.localStorage` — localStorage. Instead: Keep state in the form (host-owned) and pass it in the next render payload.
- `storage.sessionStorage` — sessionStorage. Instead: Keep state in the form (host-owned) and pass it in the next render payload.
- `storage.cookies` — document.cookie
- `legacy.attachEvent` — attachEvent (IE). Instead: addEventListener
- `legacy.parentWindow` — document.parentWindow (IE). Instead: document.defaultView
- `legacy.fireEvent` — fireEvent (IE). Instead: dispatchEvent (page side only)
- `legacy.documentMode` — document.documentMode. Instead: document.compatMode

**Degraded (use the fallback):**
- `html.input.date` — Native <input type="date">. Instead: <input type="text"> with an explicit format (e.g. DD.MM.YYYY), a placeholder and JS/host validation.

**Not tested:** `resource.externalUrl`, `bridge.onClick.keyboard`
<!-- END status:win-x86-8.3.27.1508-thin -->

Other profiles: [docs/profiles/](docs/profiles/README.md).

## 4. Talking to 1C (the bridge)

**HTML → BSL.** The field raises `ПриНажатии` (`OnClick`) for clicks in the document. Use the anchor convention:

```html
<a href="#" class="cmd" data-action="openItem" data-payload='{"id":"42"}'>Open</a>
```

The BSL handler reads `ДанныеСобытия.Anchor` (keys measured in 8.3.27: `Anchor, Button, Element, Event, Document, Href`). It validates `data-action` and `data-payload` and **sets `СтандартнаяОбработка = Ложь` for every link the page uses.** Measured facts (8.3.27 thin client):
- **An `<a href>` click that the handler does not cancel navigates the field away, even `href="#x"`. The whole document and its state are lost.** Either cancel standard processing in `ПриНажатии`, or don't use `<a href>` for in-page actions (use a `<span>` or `<button>` with `data-action`; clicks outside links also raise `ПриНажатии`, with `Anchor` undefined and `Element` set).
- Mouse clicks on the anchor, and on elements nested inside it, reach `ПриНажатии`. In that case `Element` is the inner node and `Anchor` is the link.
- `element.click()` and `dispatchEvent(new MouseEvent("click"))` also reach `ПриНажатии` (with `Event.isTrusted` false). Keyboard activation (Enter) is not measured yet.
- `ДанныеСобытия.Href` is absolute (`e1c://…#x`). Read the action from `Anchor.getAttribute("data-action")`, not from `Href`.
- Escape payloads: HTML-attribute-escape the JSON. Never put untrusted strings into `innerHTML`; use `textContent`.

**BSL → HTML.** `Элементы.Поле.Документ` is a `ВнешнийОбъект`. Measured as working:
- `getElementById` (a missing node returns `Неопределено`), `innerHTML` writes, input `.value`, `className`, `style.display`, geometry and scroll reads
- collection indexing (`.item(0)` and `[0]`)
- calling page functions through `Документ.defaultView`

Expose a small explicit API on the page:

```js
window.app = { render: function (json) { /* parse, patch DOM */ return "ok"; } };
```

Value conversion (measured):
- BSL → JS: `Неопределено` → `undefined`, `Null` → `null`, `Истина`/`Ложь` → booleans, numbers → numbers (above 2^53 precision is lost), **`Дата` → `undefined`**.
- JS → BSL: `undefined`/`null` → `Неопределено`, objects and arrays → `ВнешнийОбъект`.

**Pass one JSON string in and return a string or number out.** Send dates as ISO strings and big identifiers as strings.

**Lifecycle.** `ДокументСформирован` fires **after `DOMContentLoaded` and before `load`**. So inline scripts have already run, but images and other loads may not be finished. Do initialization in your inline script, and keep the host's DocumentComplete calls idempotent. Every HTML replacement is a new document and window: node references and page state from before are gone.

## 5. Workflow

If the `onec-html` MCP server is connected, use its tools (`lint_html`, `run_page`, `show_profile`) instead of the CLI commands below; they take the same options and return the same JSON.

1. Read the target profile (§1).
2. Write HTML/CSS/JS following §3–4.
3. Check it with the linter:
   ```
   git clone https://github.com/Jetvac/1C-HTML_Engine-AgentModule && cd 1C-HTML_Engine-AgentModule
   npm install
   node dist/cli.js lint path/to/page.html --profile <id> --format json
   ```
   Template placeholders like `{{SCROLL_TOP}}` (filled in by BSL before display) are read as `0` for analysis. Positions still point at the original file. You can also pipe generated HTML in: `... | node dist/cli.js lint - --format json`. Linked local `<script src>` and `<link rel=stylesheet>` files are checked too. Exit code `1` means at least one `error`. Use `--fail-on warning` to be strict. Fix every `error`. For each `warning`, apply the `fallback` or explain why you didn't. `info` covers guarded uses, plus behaviour 1C documents that hasn't been measured here; mention these in your report. The linter only sees what is in the file. Bridge timing, layout results and HTML that BSL assembles at runtime still need a run (step 4) or a real 1C check.
4. Run it in the emulator:
   ```
   npx playwright install webkit          # once
   node dist/cli.js run path/to/page.html --profile <id> --format json --screenshot page.png
   ```
   This loads the page in Playwright WebKit with the profile's viewport (641×759) and simulations: storage access throws, and date inputs become text. The doctype is kept as written. Requests to other hosts are blocked and logged. The JSON report has the document mode, uncaught errors, console output, blocked requests, horizontal overflow, simulation events and the lint summary. Look at the screenshot. Modes:
   - `--mode generated` (default): like an HTML string built in BSL, with no base URL, so relative assets don't load.
   - `--mode template`: serves the file's folder on 127.0.0.1, so relative CSS, JS and images load.
   - `--raw`: the same run without simulations, so you can see which differences come from the simulation layer.

   The emulator is a modern WebKit, not V8WebKit. It runs syntax and APIs that the target may reject, which is what the linter is for.

   To test the bridge, add `--scenario s.json` (format: [docs/scenarios.md](docs/scenarios.md)). A mock 1C host fires `ДокументСформирован`, delivers `data-action` anchor clicks as `OnClick` (cancelling navigation for handled actions), calls page functions, writes nodes, and replaces the document, all as the scenario says. Check `report.host.trace` and the `run.*` issues. With a measured profile (the 8.3.27 default), the host follows what was measured:
- DocumentComplete fires after `DOMContentLoaded`.
- A replacement gives a fresh window.
- Scripted clicks reach OnClick.
- An unhandled `<a href>` click destroys the document (`run.documentLost`).

For a profile that hasn't measured these, re-run with each value of the open host options (`documentComplete`, `replace`, `scriptClicks`, `unprovenClicks`). Your page should work under each. Initialization must be idempotent, and focus restore must survive a replacement.
5. Report: list any `not-tested` features you relied on and the fallbacks you used. State that results from a browser or the emulator are **simulated**. Only a run inside real 1C is **measured**.

## 6. If you find a discrepancy

If a real 1C run contradicts a profile, don't patch around it silently. Reduce it to a minimal HTML fixture and report the platform build, client kind, OS, how the document was loaded, the doctype and `document.compatMode`. Then propose a profile update.
