---
name: 1c-html
description: Write, check and test HTML/CSS/JS for the 1C:Enterprise HTML Document Field (Поле HTML-документа), an old embedded WebKit with a BSL bridge. Use when a page, template (макет) or HTML string will be shown in a 1C managed form, or when BSL code talks to such a page (ПриНажатии, ДокументСформирован, Документ.defaultView).
---

# 1C HTML Document Field

The field is not a modern browser. Before you write the page, read the rules. Check every page with the linter, and run it in the emulator when it has scripts or bridge logic.

## Tools

Use whichever is available, in this order:

1. **MCP tools** (server `onec-html`): `get_rules`, `lint_html`, `run_page`, `verify_page`, `preview_page`, `list_profiles`, `show_profile`.
2. **CLI**: `npx -y github:Jetvac/1C-HTML_Engine-AgentModule <command>`, or `node dist/cli.js <command>` inside a clone, or `onec-html.exe <command>` from the portable build (no Node.js, WebKit included).
   - `lint page.html --format json` (exit 1 = errors)
   - `run page.html --format json --screenshot page.png [--viewport 480x700] [--scenario s.json]` (needs `install-browser` once)
   - `profile list`, `profile show <id> --format json`
3. **Rules only**: [AGENTS.md](../../AGENTS.md) in the repository.

## Workflow

1. **Pick a profile.** Ask which platform build and client the page targets. If nobody knows, use the default and say so. Decide on purpose whether the page has `<!doctype html>`: with no doctype, 1C adds an HTML 4.0 Transitional one and the page runs in quirks mode. With a doctype, use the `-standards` profile.
2. **Write the page** following the rules (`get_rules` or AGENTS.md §3–4). Inline everything. Use one classic `<script>` with no `?.`, `??` or modules. Don't touch storage. Use text inputs, not `type="date"`. Use margins, not flex `gap`. Don't restack tables in quirks mode. Use `data-action` anchors and `СтандартнаяОбработка = Ложь` for the bridge. The string BSL assigns must contain `<html` (otherwise 1C loads it as a URL), and assigning the same string again reloads nothing.
3. **Lint.** Fix every `error`. For each `warning`, apply the fallback or say why you didn't.
4. **Run** when the page has scripts, layout that depends on width, or bridge calls. Run every width the form can have (default 641×759; `--viewport` or a `resize` step). Use a scenario to drive clicks and BSL reactions. Check `pageErrors`, `issues`, `host.trace` and the screenshot.
5. **Volume** when the page renders lists or tables from 1C data: give the scenario a data source and sweep sizes (`--data rows=rows.json --sweep count=100,1000,10000`, or `data`/`sweep` in `run_page`). Check `run.superlinear`, `run.slowCall` and `run.mainThreadStall`.
6. **Verify in real 1C** when 1C:Enterprise is installed: `verify page.html --scenario s.json --screenshot 1c.png` or `verify_page`. Same scenario, real field, **measured** results (user steps are script-dispatched). Do this before you call the page done.
7. **Show it** when the user asks to see the page: `preview <file>` in the background, or `preview_page`. It opens a visible window and reloads when you save the file.
8. **Report.** List the `not-tested` features you relied on and the fallbacks you used. Say which results are **simulated** (emulator) and which are **measured** (verify).

## Status list (default profile)

<!-- BEGIN status:win-x86-8.3.27.1508-thin -->
_Generated from [`profiles/win-x86-8.3.27.1508-thin.json`](../../profiles/win-x86-8.3.27.1508-thin.json) by `onec-html docs build`; do not edit by hand. 19 fail, 1 degraded, 81 pass. Full table: [docs/profiles/win-x86-8.3.27.1508-thin.md](../../docs/profiles/win-x86-8.3.27.1508-thin.md)._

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
