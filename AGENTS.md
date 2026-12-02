# AGENTS.md — writing HTML for the 1C:Enterprise HTML Document Field

You are working on HTML that will be shown inside a 1C:Enterprise managed form's **HTML Document Field** (`Поле HTML-документа`). This field is not a modern browser. Treat it as an old, embedded WebKit (Windows: "V8WebKit") with a host bridge to BSL code, a fixed viewport, and no persistent storage.

This file tells you the rules. The machine-readable source of truth is:

- [`catalog/features.json`](catalog/features.json) — every feature we track, how to detect it, and the recommended fallback.
- [`profiles/*.json`](profiles/) — measured results per target (platform build, client, OS). Status per feature: `pass`, `fail`, `degraded`, `not-tested`, `blocked-by-host`.
- [`docs/reference.md`](docs/reference.md) — the engineering background and sources.

If this file and a profile disagree, the profile wins.

## 1. Pick a target profile

Ask the developer which platform build and client kind (thin, thick, web, mobile) the page is for. If they don't know, use the default profile below and say so in your report.

| Profile | Target | Provenance |
| --- | --- | --- |
| `win-x64-8.3.25.1286-baseline` **(default)** | Windows x64, 8.3.25.1286, V8WebKit | Transcribed from one diagnostic run. Not yet re-measured. |

## 2. How to treat each status

| Status | What you do |
| --- | --- |
| `pass` | Use it, within the `scope` the profile records (e.g. "type recognition only"). |
| `degraded` | Don't rely on the native behaviour; use the catalog `fallback`. |
| `fail` | Don't use it. Use the `fallback`. Guard any unavoidable access with `try/catch`. |
| `blocked-by-host` | Don't use it; the host prevents it. |
| `not-tested` (or missing from the profile) | If the catalog marks the feature `documented` (1C describes it), use it and verify in a real client. Otherwise **assume unsupported**. Use the fallback, or feature-detect at runtime *and* ship the fallback. Never let an untested feature break the page. For `js-syntax.*` there is no runtime detection: one unparseable construct kills the whole `<script>`, so avoid it. |

## 3. Hard rules (default profile)

<!-- BEGIN constraints:win-x64-8.3.25.1286-baseline (hand-maintained until `onec-html docs build` exists) -->

**JavaScript**
- Write **ES5** syntax: `var`, `function`, string concatenation, plain `for` loops. Modern syntax (`let`/`const`, arrows, template literals, classes, destructuring, spread, default params, `for...of`, `async`/`await`, `?.`, `??`, modules) is `not-tested` in this profile.
- One classic inline `<script>`, no `type="module"`. If you author in modern JS, transpile and bundle to an ES5 IIFE.
- Measured as working: `querySelector(All)`, `addEventListener`, `dispatchEvent` (page-side only), `JSON`, `requestAnimationFrame`, `matchMedia`, `getComputedStyle`, `classList`, `dataset`, `getElementsByClassName`, `getBoundingClientRect`, `textContent`, `innerText`, `insertAdjacentHTML`, `tbody.innerHTML`.
- Not tested — avoid or feature-detect with a fallback: `Promise`, `fetch`, observers (`Mutation`/`Resize`/`Intersection`), `customElements`, `Object.assign`, `Array.from`, `Array.prototype.includes`, `NodeList.forEach`, `Element.closest`, `Intl`.
- Absent: `attachEvent`. `document.documentMode` is `null`. Don't use IE APIs (`parentWindow`, `fireEvent`).

**Storage and state**
- `localStorage` and `sessionStorage` **throw** (`The operation is insecure.`). Don't touch them, not even in feature detection outside `try/catch`.
- Keep any state that must survive a re-render in the **form** (host side) and pass it back in the next render. In-page variables, nodes and timers die with the document.
- `window.name` is readable/writable, but its lifetime across document replacement is unknown. Don't put sensitive data there.

**HTML and controls**
- `<input type="date">` becomes a text field. Use `type="text"` with an explicit format (e.g. `ДД.ММ.ГГГГ`), a placeholder, and validation.
- `type="number"` is recognised, but its editing, paste and decimal-separator behaviour is untested. Validate on the host.
- `placeholder`, `readonly`, `maxlength` and disabled `<select>` work.
- Don't use `<dialog>`, `<template>` or `<details>` (not tested).

**CSS and layout**
- Measured as working: basic Flexbox, basic Grid, `inline-block`, `box-sizing: border-box`, width media queries, `position: fixed`, `overflow:auto` containers.
- **Do not** make a table responsive by setting `td`/`th` to `display:block`: the cells stayed side by side. Render a separate narrow layout (a `div` list) and show one view at a time.
- Not tested: flex `gap` (use margins), CSS variables (inline the values), `@supports`, `calc()`, `position: sticky`, transforms, transitions, `@font-face`. Prefer system fonts.
- Media queries evaluate against the **field** viewport (measured initial size 641 × 759 CSS px), not the 1C window.
- The probe document ran in **quirks mode** (`BackCompat`). Document scroll lives on `body.scrollTop`, and `documentElement.scrollTop` stays `0`. Prefer your own explicit scroll container. When you must read document scroll, use `document.scrollingElement || document.body`.
- Keep the doctype the existing documents use. Adding `<!doctype html>` may change layout. Whether it gives `CSS1Compat` in the host is untested.

**Resources**
- Inline SVG, SVG `data:` URIs in CSS, and `data:` images work.
- Avoid external `http(s)` resources, web fonts and iframes. Inline everything into the generated HTML.

<!-- END constraints:win-x64-8.3.25.1286-baseline -->

## 4. Talking to 1C (the bridge)

**HTML → BSL.** The field raises `ПриНажатии` (`OnClick`) for navigation clicks. Use the anchor convention:

```html
<a href="#" class="cmd" data-action="openItem" data-payload='{"id":"42"}'>Open</a>
```

The BSL handler reads the anchor from the event data, validates `action` and `payload`, and sets `СтандартнаяОбработка = Ложь` for actions it handles. Rules:
- Only a **real user click on an `<a>`** is a candidate for reaching BSL. A DOM `click` listener, `element.click()` or `dispatchEvent()` is **not** proof that BSL was called: the bridge behaviour for these is `not-tested`.
- Escape payloads: HTML-attribute-escape the JSON. Never put untrusted strings into `innerHTML`; use `textContent`.
- Leave ordinary links that the application doesn't handle alone.

**BSL → HTML.** BSL can reach the DOM (`Элементы.Поле.Документ.getElementById(...)`). Measured as working: `innerHTML` writes on `div`/`tbody`, input `.value`, `className`, `style.display`, and geometry and scroll reads. For anything more complex, expose a small explicit API on the page and have BSL call it:

```js
window.app = { render: function (json) { /* parse, patch DOM */ return "ok"; } };
```

Pass primitives or a single JSON string. Calling page functions from BSL is `not-tested` in this profile. Value conversion (`Неопределено`, `null`, `false`, `0`, `""`) is unverified.

**Lifecycle.** `ДокументСформирован` (`DocumentComplete`) order relative to inline scripts and `load` is `not-tested`. Make initialization idempotent, tag each document generation, and don't assume `DocumentComplete` arrives after your script ran. After the host replaces the document, every node reference it held is stale.

## 5. Workflow

1. Read the target profile (§1).
2. Write HTML/CSS/JS following §3–4.
3. Check it with the linter:
   ```
   git clone https://github.com/Jetvac/1C-HTML_Engine-AgentModule && cd 1C-HTML_Engine-AgentModule
   npm install
   node dist/cli.js lint path/to/page.html --profile <id> --format json
   ```
   You can also pipe generated HTML in: `... | node dist/cli.js lint - --format json`. Linked local `<script src>` and `<link rel=stylesheet>` files are checked too. Exit code `1` means at least one `error`. Use `--fail-on warning` to be strict. Fix every `error`. For each `warning`, apply the `fallback` or explain why you didn't. `info` covers guarded uses, plus behaviour 1C documents that hasn't been measured here; mention these in your report. The linter only sees what is in the file. Bridge timing, layout results and HTML that BSL assembles at runtime still need a run (step 4) or a real 1C check.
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

   To test the bridge, add `--scenario s.json` (format: [docs/scenarios.md](docs/scenarios.md)). A mock 1C host fires `ДокументСформирован`, delivers `data-action` anchor clicks as `OnClick` (cancelling navigation for handled actions), calls page functions, writes nodes, and replaces the document, all as the scenario says. Check `report.host.trace` and the `run.*` issues. Re-run with the host options the real client hasn't pinned down: `documentComplete` (`load` / `domcontentloaded`), `replace` (`navigate` / `document-write`), `scriptClicks` and `unprovenClicks`. Your page should work under each. Initialization must be idempotent, and focus restore must survive a replacement.
5. Report: list any `not-tested` features you relied on and the fallbacks you used. State that results from a browser or the emulator are **simulated**. Only a run inside real 1C is **measured**.

## 6. If you find a discrepancy

If a real 1C run contradicts a profile, don't patch around it silently. Reduce it to a minimal HTML fixture and report the platform build, client kind, OS, how the document was loaded, the doctype and `document.compatMode`. Then propose a profile update.
