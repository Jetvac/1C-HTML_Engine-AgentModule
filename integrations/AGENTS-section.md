## HTML for the 1C HTML Document Field

HTML shown in a 1C:Enterprise HTML Document Field (`Поле HTML-документа`) runs in an old embedded WebKit with a BSL bridge, not in a modern browser. This covers HTML built as strings in BSL modules and HTML kept in templates (`макеты`). Before you write or change such HTML:

1. **Read the rules.** Call `get_rules` (MCP server `onec-html`) or read https://github.com/Jetvac/1C-HTML_Engine-AgentModule/blob/main/AGENTS.md. Ask which platform build and client the page targets; if nobody knows, use the default profile and say so.
2. **Hard limits (8.3.27 thin client).**
   - Use one classic inline `<script>`. Don't use `?.`, `??`, modules, `fetch`, `localStorage`, `sessionStorage`, cookies, `ResizeObserver`, `IntersectionObserver`, custom elements or `<dialog>`.
   - Use margins instead of flex `gap`, and `<input type="text">` with a format instead of `type="date"`.
   - Don't restack tables with `display: block`; render a separate narrow layout.
   - Inline every asset; don't load external URLs.
   - Without `<!doctype html>`, 1C adds an HTML 4.0 Transitional doctype and the page runs in quirks mode. Decide this on purpose.
   - The string you assign must contain `<html`; otherwise 1C loads it as a URL. Assigning the same string again reloads nothing.
3. **Bridge.** Clicks raise `ПриНажатии`. Mark commands with `<a href="#" data-action="…" data-payload='{…}'>`, and in BSL set `СтандартнаяОбработка = Ложь` for every link; otherwise the field navigates away and the document is lost. Call page functions through `Элементы.Поле.Документ.defaultView`. Pass one JSON string in and get a string out; a BSL `Дата` arrives as `undefined`. `ДокументСформирован` fires after `DOMContentLoaded` and before `load`; call the new page's functions there, because a call right after `ПолеHTML = …` still reaches the old document.
4. **Check.**
   - Lint every page (`lint_html`, or `onec-html lint page.html`) and fix every error.
   - If the page has scripts, width-dependent layout or bridge calls, also run it in the emulator (`run_page`, or `onec-html run page.html --scenario s.json`).
   - Emulator results are simulated. If 1C:Enterprise is installed, confirm in real 1C with `verify_page` (or `onec-html verify page.html --scenario s.json`).

Without MCP, the CLI is `npx -y github:Jetvac/1C-HTML_Engine-AgentModule <command>`. Without Node.js, use `onec-html.exe <command>` from the portable build.
