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

**Features the catalog doesn't track.** The catalog tracks features that are known or suspected to differ in the field. V8WebKit identifies as AppleWebKit 605.1 (Safari 11–12 era, 2017–2018), and ES2017 is measured as working. So ES5 and ES2015–2017 built-ins (`Array.prototype.filter`, `Number.prototype.toFixed`, `document.createDocumentFragment`, …), CSS 2.1 selectors and properties, and flexbox details such as `order` and `flex-wrap` are fine to use without a fallback. Treat anything newer than Safari 12 that isn't in the catalog as `not-tested`. If you rely on such a feature, say so in your report.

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
_Generated from [`profiles/win-x86-8.3.27.1508-thin.json`](profiles/win-x86-8.3.27.1508-thin.json) by `onec-html docs build`; do not edit by hand. 19 fail, 1 degraded, 81 pass. Full table: [docs/profiles/win-x86-8.3.27.1508-thin.md](docs/profiles/win-x86-8.3.27.1508-thin.md)._

**Does not work:**
- `html.element.dialog` — <dialog> element. Instead: Positioned <div> overlay managed by your own script.
- `html.focus.tabToLinks` — Tab moves keyboard focus to links (<a href>, also with tabindex="0"). Instead: Put keyboard-reachable actions on <button data-action>: Tab reaches it, and its clicks raise ПриНажатии with Anchor undefined and Element the button (see bridge.onClick.buttonKeyboard for Enter/Space…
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
- `element.click()` and `dispatchEvent(new MouseEvent("click"))` also reach `ПриНажатии` (with `Event.isTrusted` false). An `<a>` without `href` (or `tabindex`) can't take focus at all, so give command links `href="#"`.
- **Tab never stops on links in the field**, not even on `<a href tabindex="0">`. It moves between buttons and form controls only. Enter on a link focused from script (`link.focus()`) does raise `ПриНажатии` (`Event.detail` 0). For actions a keyboard user must reach, use `<button type="button" data-action>`: Tab reaches it, and a mouse click, Enter or Space on it raises `ПриНажатии` with `Anchor` undefined and `Element` the button, so BSL must read `data-action` from `Element` when `Anchor` is undefined. Or move focus to the link from script.
- The page's own click listeners run **before** `ПриНажатии` reads the anchor (measured for mouse, script and Enter clicks), so a listener that updates `data-payload` at click time is seen by BSL. Keeping it current on `input`/`change` still works too.
- `ДанныеСобытия.Href` is absolute (`e1c://…#x`). Read the action from `Anchor.getAttribute("data-action")`, not from `Href`.
- Escape payloads: HTML-attribute-escape the JSON. Never put untrusted strings into `innerHTML`; use `textContent`.

**BSL → HTML.** `Элементы.Поле.Документ` is a `ВнешнийОбъект`. Measured as working:
- `getElementById` (a missing node returns `Неопределено`)
- writes that were read back: `innerHTML`, input `.value`, `className`, `style.display` (so `.value` works both ways)
- geometry reads (`offsetWidth`, …) and `scrollTop` reads
- host writes don't fire page events: setting `.value` from BSL raises no `input`/`change`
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

**Setting the field's HTML** (measured with `onec-html verify`, 8.3.27 thin client):
- **The string must contain `<html`** (any case). Otherwise 1C treats it as a URL and navigates to it: `ПолеHTML = "<p>Привет</p>"` shows an error page. A doctype, `<head>` or `<body>` alone is not enough. Always build a whole document: `<html>…</html>`.
- **Setting the same string again does nothing.** No reload, no `ДокументСформирован`, and the page keeps its state. When you need a fresh document with the same content, change the string (e.g. a counter in a comment).
- After `ПолеHTML = …`, the rest of the BSL handler runs before the new document loads: a page-function call on the next line still reaches the **old** document. Call the new page's functions in `ДокументСформирован`.

## 5. Workflow

**Running the tool.** Without a clone: `npx -y github:Jetvac/1C-HTML_Engine-AgentModule <command>` (written as `onec-html <command>` below). In a clone, run `npm install` once, then `node dist/cli.js <command>`. With the portable build (no Node.js; see README), run `onec-html.exe <command>` from its folder; WebKit is already included. If the `onec-html` MCP server is connected, use its tools (`lint_html`, `run_page`, `show_profile`) instead. They take the same options and return the same JSON. To set up the server and rules for another agent (Codex, Cursor, VS Code, Windsurf/Devin) in a 1C project, see [docs/agents.md](docs/agents.md).

1. Read the target profile (§1).
2. Write HTML/CSS/JS following §3–4.
3. Check it with the linter:
   ```
   onec-html lint path/to/page.html --profile <id> --format json
   ```
   - **Template placeholders** like `{{SCROLL_TOP}}` (filled in by BSL before display) are read as `0`. Positions still point at the original file.
   - **Generated HTML** can be piped in: `... | onec-html lint - --format json`.
   - **Linked files:** local `<script src>` and `<link rel=stylesheet>` files are checked too.
   - **Exit code and severities:** exit code `1` means at least one `error`; use `--fail-on warning` to be strict. Fix every `error`. For each `warning`, apply the `fallback` or explain why you didn't. `info` covers guarded uses, plus behaviour 1C documents that hasn't been measured here; mention these in your report.
   - **What it can't see:** the linter only reads what is in the file. Elements your script creates (e.g. `data-action` links built in JS), bridge timing, layout results and HTML that BSL assembles at runtime need a run (step 4) or a real 1C check.
4. Run it in the emulator:
   ```
   onec-html install-browser               # once; installs the WebKit build this package's Playwright needs
   onec-html run path/to/page.html --profile <id> --format json --screenshot page.png
   onec-html run path/to/page.html --viewport 480x700 --screenshot narrow.png
   ```
   - **What a run does:** it loads the page in Playwright WebKit with the profile's simulations. Storage access throws, date inputs become text, and APIs the profile measured as missing (`fetch`, `ResizeObserver`, …) are removed, so feature checks take your fallback path. Where the profile measured that Tab skips links, `press Tab` skips them too. The doctype is kept as written. Requests to other hosts are blocked and logged.
   - **Field size:** the default is **641×759**. The field's real size depends on your form, so run every width the form can have, at least the narrowest. `--viewport` sets the size; a scenario step `{"resize": "480x700"}` changes it mid-run.
   - **The report:** JSON with the document mode, uncaught errors, console output, blocked requests, horizontal overflow, simulation events and the lint summary. Look at the screenshot.
   - **Modes:**
     - `--mode generated` (default): like an HTML string built in BSL, with no base URL, so relative assets don't load.
     - `--mode template`: serves the file's folder on 127.0.0.1, so relative CSS, JS and images load.
     - `--raw`: the same run without simulations, so you can see which differences come from the simulation layer.

   **Performance and data volume.** Every run reports load times, the script and layout time of each page-function call, and main-thread stalls (`performance`, plus `run.slowCall` / `run.mainThreadStall`). To test with real-sized data, give the scenario a data source and render it at several sizes:
   ```
   onec-html run page.html --scenario s.json --data rows=rows.json --sweep count=100,1000,10000 --format text
   ```
   The scenario passes `{"$json": "rows", "count": "$count"}` to the render function. The source is a JSON file or a small `.mjs` module that builds the rows. A `run.superlinear` warning means the page's cost per row grows with the data. These timings come from a modern WebKit; compare sizes and versions with them, and expect 1C to be slower.

   **Showing the page to the user.** When the user asks to see the page, run `onec-html preview page.html` (MCP: `preview_page`). It opens a visible window with the same field size, simulations and mock host. Host events print as they happen, and saving the file re-renders it. Run it in the background; it ends when the user closes the window (or types `q` and Enter in its terminal).

   The emulator is a modern WebKit, not V8WebKit. It runs syntax and APIs that the target may reject; the linter catches those. A `run.notSimulated` **warning** means the page uses a layout feature the emulator renders but 1C doesn't (e.g. restacked table cells), so the screenshot will look right where 1C won't.

   **Testing the bridge.** Add `--scenario s.json` (format: [docs/scenarios.md](docs/scenarios.md)). A mock 1C host does what the scenario says: it fires `ДокументСформирован`, delivers `data-action` anchor clicks as `OnClick` (cancelling navigation for handled actions), calls page functions, writes nodes, and replaces the document. Scenario steps cover clicking, typing, holding keys (`keyDown`/`keyUp`), `fill`, `scroll` and `resize`. If your templates carry more than `data-payload` (e.g. `data-value`, `data-focus-target`), list those attributes in `host.captureAttributes` to see them in the trace and use them in reactions. A step with `"as": "state"` keeps its result, and later steps or the `onDocumentComplete` reaction use it as `"$state"`, so you can model "save state → replace document → restore". Check `report.host.trace` and the `run.*` issues.

   With a measured profile (the 8.3.27 default), the host follows what was measured:
   - DocumentComplete fires after `DOMContentLoaded`. The emulator can't hold back `load`, so `load` may already have fired; the trace entry says so.
   - A replacement gives a fresh window.
   - Scripted clicks reach OnClick.
   - An unhandled `<a href>` click destroys the document (`run.documentLost`).
   - A string without `<html` shows an error page (`run.loadedAsUrl`), the same string again reloads nothing (`run.sameHtmlNoReload`), and a `replaceDocument` inside a reaction loads only after the reaction, so its later calls reach the old document (`run.callBeforeReplace`).

   For a profile that hasn't measured these, re-run with each value of the open host options (`documentComplete`, `replace`, `scriptClicks`, `unprovenClicks`). Your page should work under each. Initialization must be idempotent, and focus restore must survive a replacement.
5. **Verify in real 1C** when 1C:Enterprise is installed on this machine (Windows; the training edition works):
   ```
   onec-html verify path/to/page.html --scenario s.json --screenshot 1c.png --format json
   ```
   (MCP: `verify_page`.) It opens the thin client with a small processor, loads the page into a real HTML document field sized to `--viewport` (default 641×759), and plays the same scenario. The report has the same shape as `run`'s, with `evidence: "measured"`: page errors, console, `OnClick` / `ДокументСформирован` events, call results with their 1C types, timings, and a screenshot of the 1C window. Differences from `run`:
   - Host steps (`call`, `set*`, `getElementById`, `replaceDocument`) are real BSL. Inside a reaction, `replaceDocument` doesn't wait for the new document, because a BSL handler can't.
   - User steps (`click`, `fill`, `press`, …) are dispatched by page script, so events have `isTrusted = false` and keys have no default action. `resize` is skipped.
   - It takes 10–30 s and a 1C window opens and closes. Run it before you call a page done, and whenever `run` and your expectations disagree.
6. Report: list any `not-tested` features you relied on and the fallbacks you used. State whether results are **simulated** (browser, emulator) or **measured** (`verify`, or a run in the user's 1C).

## 6. If you find a discrepancy

If a real 1C run contradicts a profile, don't patch around it silently. Reduce it to a minimal HTML fixture and report the platform build, client kind, OS, how the document was loaded, the doctype and `document.compatMode`. Then propose a profile update.
