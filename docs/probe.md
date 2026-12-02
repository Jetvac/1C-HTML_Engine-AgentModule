# Measuring a 1C client with the probe

The probe is the only way a profile gets **measured** results. It's an external data processor (`OnecHtmlProbe.epf`) whose form puts a self-checking page into an HTML document field. The page tests HTML, CSS, JS syntax and APIs, layout, storage and resources from the inside. The form's BSL code tests everything that crosses the boundary:
- DOM access from 1C
- value conversion in page-function calls
- which clicks raise `ПриНажатии`
- when `ДокументСформирован` fires
- what document replacement does to page globals

Then it loads the same page with `<!doctype html>` for a second report. `onec-html probe import` turns the combined report into two profiles: `<target>` (HTML without a doctype) and `<target>-standards`.

## Requirements

- 1C:Enterprise 8.3 on Windows: the full platform, or the training edition (`1cv8t`). Designer is used in batch mode to assemble the `.epf`, and a scratch file infobase is created automatically.
- Node 20+ and this repository (`npm install`).

## Run it

```
node dist/cli.js probe build            # writes build/probe/OnecHtmlProbe.epf (finds the newest installed platform; or --platform <1cv8.exe>)
node dist/cli.js probe run              # automatic part: opens 1C, collects, closes (about 15 s)
node dist/cli.js probe run --manual     # automatic part + click tests you perform; report is written when you press "Собрать отчет"
node dist/cli.js probe import build/probe/report-manual.json
```

In the manual run, do the steps listed on the page:
1. Mouse click on **plain link**.
2. Mouse click on the **[icon]** inside the second link.
3. **Keyboard only:** Tab to **keyboard link** and press Enter.
4. Click **unhandled link** last.
5. Press **Собрать отчет**.

The import checks how each click was made using the event data 1C reported (`Event.isTrusted`, `Event.detail`, target element). A mouse click on the keyboard link doesn't count as a keyboard activation.

You can also open `OnecHtmlProbe.epf` in any infobase with *File → Open* and press **Собрать отчет**. Without a launch parameter, the report is saved to `%TEMP%\onec-html-probe-report.json` and also shown in the form, so you can copy it if writing the file fails.

`import` prints which statuses changed compared with existing profiles. Commit the new or updated `profiles/*.json` together with the probe report under `fixtures/probe/`. Replace local paths in `e1c://` URLs with `<infobase>`; `probe import` already scrubs them from profiles.

## What a 1C run has shown (8.3.27.1508, thin client, Windows)

- **HTML without a doctype gets `<!DOCTYPE html PUBLIC "-//W3C//DTD HTML 4.0 Transitional//EN">` from 1C, so it runs in quirks mode (BackCompat).** `<!doctype html>` gives standards mode (CSS1Compat).
- The document is `about:blank` with origin `null`. Relative URLs resolve against `e1c://filev/<infobase>`. `localStorage`, `sessionStorage` and cookies don't work.
- `ДокументСформирован` fires after `DOMContentLoaded` and **before** `load`.
- Replacing the HTML gives a fresh window: page globals and `window.name` don't survive.
- **A click on `<a href="#x">` that `ПриНажатии` doesn't cancel navigates the field away. The document is lost.** Always set `СтандартнаяОбработка = Ложь` for links the page uses.
- `ПриНажатии` also fires for clicks outside links (`Anchor` undefined) and for scripted `element.click()` / `dispatchEvent()`. Event data keys: `Anchor, Button, Element, Event, Document, Href`. `Href` is absolute (`e1c://…#x`).
- Calling page functions from BSL works:
  - BSL → JS: `Неопределено` → `undefined`, `Null` → `null`, **`Дата` → `undefined`**. Integers above 2^53 lose precision.
  - JS → BSL: `undefined`/`null` → `Неопределено`, objects and arrays → `ВнешнийОбъект`.
  - Pass dates and identifiers as strings.
- JS: ES2017-level syntax works (`let`/`const`, arrows, template literals, classes, destructuring, spread, default params, `for...of`, `async`/`await`, `Promise`). `?.`, `??` and ES modules don't. There's no `fetch`, `ResizeObserver`, `IntersectionObserver`, custom elements or `<dialog>`. Flex `gap` doesn't work.

The full results are in [`profiles/win-x86-8.3.27.1508-thin.json`](../profiles/win-x86-8.3.27.1508-thin.json).

## Files

| Path | What |
| --- | --- |
| [`probe/page/probe.html`](../probe/page/probe.html) | The probe page. Plain ES5 so it runs anywhere. Syntax checks compile with `new Function`, so a parse error can't stop the page. |
| [`probe/1c/Module.template.bsl`](../probe/1c/Module.template.bsl) | The form module. The build embeds the page at `// @@PROBE_PAGE@@`. |
| [`src/probe/build.ts`](../src/probe/build.ts) | Generates the processor's XML sources and runs `DESIGNER /LoadExternalDataProcessorOrReportFromFiles`. |
| [`src/probe/import.ts`](../src/probe/import.ts) | Report → profiles. |
| [`fixtures/probe/`](../fixtures/probe/) | Real reports used by the tests. |
