# Running a page in real 1C (`verify`)

`run` loads a page in a modern WebKit and simulates 1C. `verify` loads it in a **real** HTML document field of the 1C client on this machine, so its results are **measured**.

```
onec-html verify page.html --format text
onec-html verify page.html --scenario page.scenario.json --data rows=rows.json --screenshot 1c.png
```

MCP: `verify_page`, with the same arguments as `run_page` plus `platform` and `timeoutSec`. It returns the screenshot as an image.

## Requirements

- Windows with 1C:Enterprise 8.3. The full platform or the training edition (`1cv8t`) works. The newest installed version is used; pick one with `--platform "<path to 1cv8.exe or 1cv8t.exe>"`.
- A desktop session: a 1C window opens for 5–30 s and closes by itself. Don't click in it while it runs.

The first run builds `OnecHtmlVerify.epf` with Designer (about 10 s) and creates a scratch infobase. Both are cached in `%LOCALAPPDATA%\onec-html\verify\` and rebuilt only when the platform or the processor changes (`--rebuild` forces it).

## What happens

1. onec-html writes a job folder. It holds the page with one script added before the page's own, the scenario converted for BSL, and the test data already resolved.
2. It starts the thin client with `/Execute OnecHtmlVerify.epf`. The processor's form has one HTML document field.
3. The form sizes the field to `--viewport` (default 641×759, the same as `run`). It measures `innerWidth`/`innerHeight` at two field sizes, then sets the size that gives the requested pixels.
4. It sets the page as the field's HTML and plays the scenario:
   - `onDocumentComplete` steps run in the real `ДокументСформирован` handler.
   - `onClick` steps run in the real `ПриНажатии` handler. Handled actions (`host.handledActions`, default all) get `СтандартнаяОбработка = Ложь`. `$action`, `$payload`, `$href` and `$attr.<name>` (`host.captureAttributes`) work as in `run`.
   - Host steps are real BSL: `call` runs `Документ.defaultView.<name>(...)`, and `getElementById`, `setValue`, `setInnerHTML`, `setClassName`, `setStyleDisplay` and `replaceDocument` touch the document from BSL.
   - User steps (`click`, `scriptClick`, `dispatchClick`, `fill`, `type`, `focus`, `scroll`, `press`, `keyDown`, `keyUp`) are performed by the added script in the page. Their events have `isTrusted = false`, and keys have no default action (Enter doesn't activate a link or submit, Tab doesn't move focus). `type` imitates the keyboard key by key: `keydown`, `keypress`, the character inserted at the caret (replacing a selection, unless a listener cancelled the key), one `input`, `keyup`. `resize` is skipped.
   - So `verify` confirms layout and the HTML ↔ BSL bridge. Keyboard behaviour that depends on trusted input (focus after Enter, a key handled twice, IME) still needs a check with the physical keyboard in 1C.
   - `wait`, `snapshot`, `screenshot` and `as` / `vars` work as in `run`. A screenshot is of the whole 1C window.
5. When nothing is left to do (plus `--settle`, default 1000 ms), the form collects each document's report, asks for the final screenshot, writes `result.json` and exits.

## What the added script does

It is the only change to the page:
- It records uncaught errors (line numbers are corrected to point into your page), `console.*` output, failed resource loads and load timing.
- It makes `alert`, `confirm` and `prompt` return at once (`confirm` answers OK) instead of blocking the run. Each call is reported as `verify.dialog`.

The script contains no `<html` text, so it can't change how 1C reads the string (see below).

## The report

It has the same shape as `run`'s, with `evidence: "measured"`:
- `platform`: version, client, OS.
- `document`: mode, doctype, field size, content size, timing.
- `events`: `load-document`, `DocumentComplete` (with `loadAlreadyFired`), `OnClick`, `document-lost`.
- `console`, `pageErrors`, `dialogs`, `network.failed`.
- `host.trace`: everything in order, including each `call` with its 1C result type (`Строка`, `Число`, `ВнешнийОбъект`, ...).
- `performance`: per-document load timing and per-call time as seen from BSL.
- `lint`: the linter result for the chosen profile.
- `screenshots`.

Issues reuse the `run.*` ids where they mean the same thing (`run.pageError`, `run.callMissingFunction`, `run.documentLost`, `run.sameHtmlNoReload`, `run.callBeforeReplace`, ...). In the trace, `generation` is the document that was in the field at that moment: it changes when `ДокументСформирован` fires for the new document, not when the HTML is assigned, so a call made right after an assignment shows the old generation (and `run.callBeforeReplace`). Assigning the same string is logged as a skipped load, and the run doesn't wait for a `ДокументСформирован` that won't come.

Issues only `verify` can see:

| Id | Meaning |
| --- | --- |
| `verify.loadedAsUrl` | The string has no `<html`, so 1C navigated to it as a URL instead of showing it. |
| `verify.noDocumentComplete` | `ДокументСформирован` didn't fire within 15 s. |
| `verify.pageNotInstrumented` | A document loaded, but its scripts never ran. |
| `verify.actionTargetMissing`, `verify.actionFailed` | A user step found no element, or threw. |
| `verify.viewportNotSet`, `verify.viewportDiffers` | The field couldn't be sized as asked. Form units are coarse, and a small 1C window limits the size. |
| `verify.stepSkipped`, `verify.dialog`, `verify.screenshotFailed`, `verify.hostError` | As named. |

## Measured with verify (8.3.27.1508, thin client)

- **The field shows a string as HTML only if it contains `<html`** (any case, anywhere). Anything else is loaded as a URL: `<p>x</p>`, `<body>…</body>`, `<!doctype html><p>…` and `<head>…</head><p>…` all end in a "couldn't resolve host" page.
- **Assigning the string the field already has reloads nothing.** There is no new document and no `ДокументСформирован`, and page state survives.
- **A page-function call right after `ПолеHTML = …` reaches the old document**, because the new one loads after the handler returns.
- **A click inside a click:** a button whose listener calls `link.click()` raises `ПриНажатии` for the link first, then for the button.
- `Неопределено` arrives in JS as `undefined`, and numbers as numbers (as the probe measured).

The measured profiles record the first three as host behaviour (`stringWithoutHtmlTag`, `sameHtml`, `replaceTiming`), so `run` models them too (`run.loadedAsUrl`, `run.sameHtmlNoReload`, `run.callBeforeReplace`) and `lint` flags a page without `<html` (`lint.noHtmlTag`).

## Troubleshooting

- **"1C exited without writing a result"**: the message includes what 1C reported (`/Out` log). A compile error in the processor or a runtime error dialog are the usual causes. Run with `--keep-job` and look at `job.json` and `client.log` in the job folder.
- **Timeout**: a modal dialog in the 1C window (for example a platform message) stops the run. Raise `--timeout <s>` for slow pages.
- **The field is smaller than asked**: the 1C main window is too small. Maximize it once; 1C remembers the size.
