# Mock 1C host scenarios

`onec-html run page.html --scenario s.json` puts a **mock 1C host** around the page. It stands in for the managed form:
- it fires `ДокументСформирован` (DocumentComplete);
- it turns clicks on `data-action` anchors into `ПриНажатии` (OnClick);
- it plays a scenario: user steps plus "BSL handler" reactions (calls to page functions, DOM writes, document replacement).

Everything it does goes into an ordered trace.

The mock host is a **model**. Where the profile has measured how 1C behaves, the host follows the profile. Everything else comes from the `host` options and is listed under `assumptions` in the report. Test the variants your page must survive, then confirm in real 1C.

`onec-html verify page.html --scenario s.json` plays the same file in a real 1C field ([docs/verify.md](verify.md)). Host steps run as real BSL, user steps are dispatched by page script, and inside a reaction `replaceDocument` doesn't wait for the new document (a BSL handler can't).

## File format

```json
{
  "description": "optional",
  "host": { "handledActions": "*" },
  "vars": { "state": "" },
  "onDocumentComplete": { "steps": [ { "call": "app.render", "args": ["{\"rows\":[]}", "$state"] } ] },
  "onClick": {
    "save": { "delayMs": 50, "steps": [ { "call": "app.applySaved", "args": ["$payload"] } ] },
    "*":    { "steps": [] }
  },
  "steps": [
    { "fill": "RU-01", "into": "#tag" },
    { "click": "#save" },
    { "scroll": "#list", "top": 300 },
    { "call": "app.getState", "as": "state" },
    { "replaceDocument": { "file": "page.html" } },
    { "snapshot": "after re-render" }
  ]
}
```

### `host` options

| Option | Values (default first) | Meaning |
| --- | --- | --- |
| `documentComplete` | `load`, `domcontentloaded`, `none` | When DocumentComplete fires. **Measured in 8.3.27:** after `DOMContentLoaded`, before `load`. A measured profile sets it. The emulator fires as soon as it can, but it can't hold `load` back, so for a fast document `load` may already have fired (`loadAlreadyFired` in the trace). |
| `documentCompleteDelayMs` | `0` | Extra delay before DocumentComplete. |
| `handledActions` | `"*"` or `["save", …]` | Actions the BSL handler recognises. For these it sets `СтандартнаяОбработка = Ложь`, which cancels the link's navigation. Other anchors navigate normally. |
| `scriptClicks` | `drop`, `deliver` | Whether `element.click()` / `dispatchEvent()` reach OnClick. **Measured in 8.3.27:** they do. The profile decides, and this option is ignored. |
| `unprovenClicks` | `deliver`, `drop` | Keyboard activation (Enter on a focused link) and clicks on an element nested inside the anchor. **8.3.27:** nested clicks are measured (delivered); keyboard is not measured, so this option still decides it. |
| `captureAttributes` | `[]` or `["data-value", "data-focus-target"]` | Extra attributes read from the clicked anchor (or the clicked element when there is no anchor) at click time. They appear on the `OnClick` trace entry and as `"$attr.data-value"` in `onClick` reaction steps. `data-action` and `data-payload` are always read. |
| `replace` | `navigate`, `document-write` | How a document replacement happens. `navigate` gives a fresh document and window, so page globals are gone. `document-write` writes into the same window. **Measured in 8.3.27:** `navigate`. |
| `stringWithoutHtmlTag` | `shown`, `loads-as-url` | What the field does with a string that has no `<html`. `loads-as-url` shows an error page instead of the page (`run.loadedAsUrl`); ДокументСформирован still fires. **Measured in 8.3.27:** `loads-as-url`. |
| `sameHtml` | `reload`, `no-reload` | Setting the string the field already has. `no-reload`: no new document and no ДокументСформирован; page state survives (`run.sameHtmlNoReload`). **Measured in 8.3.27:** `no-reload`. |
| `replaceTiming` | `immediate`, `after-handler` | When a `replaceDocument` inside a reaction (a BSL handler) loads. `after-handler`: once the reaction's steps are done, so its later steps reach the old document (`run.callBeforeReplace`). Top-level steps always wait for the new document. **Measured in 8.3.27:** `after-handler`. |

The profile overrides these options:
- **Clicks:** a recorded status for `bridge.onClick.keyboard`, `bridge.onClick.nested` or `bridge.onClick.elementClick` sets that click kind: `pass` → deliver, `fail` → drop.
- **DocumentComplete and replacement:** recorded host behaviour sets `documentComplete`, `replace`, `stringWithoutHtmlTag`, `sameHtml` and `replaceTiming`. The last three were measured with `onec-html verify` ([verify.md](verify.md)); without a measured profile the permissive defaults apply.

The options a profile decided are listed in `report.host.measuredFromProfile`, and `report.host.clickPolicy` shows what actually applies.

### Steps

Each step is an object with exactly one action key.

| Step | Who | What it does |
| --- | --- | --- |
| `{"click": "#sel"}` | user | Real mouse click (trusted event). |
| `{"press": "Enter", "on": "#sel"}` | user | Focuses `#sel` (if given), then presses the key. If `#sel` can't take focus (e.g. an `<a>` without `href`), the key goes to the document and the run warns `run.focusNotApplied`. `Tab` follows the profile: where it measured `html.focus.tabToLinks` as fail (8.3.27), Tab skips `<a href>` even with `tabindex="0"`. |
| `{"keyDown": "Enter", "on": "#sel"}`, `{"keyUp": "Enter"}` | user | Press and release separately, e.g. to hold Enter across a document replacement. A second `keyDown` of a key that is still down sends an auto-repeat `keydown` (`event.repeat` true), which is how a held key reaches the new document. |
| `{"type": "text", "into": "#sel"}` | user | Focuses the field and types character by character **at the caret**, without clearing it. WebKit puts the caret at the start of a field focused this way. With `"into": ""` (or no `into`) it types into the element that has focus and keeps its caret, e.g. after a `call` that set the selection. Use `fill` to replace the value. |
| `{"fill": "text", "into": "#sel"}` | user | Replaces the field's value and fires `input`, like a user selecting all and typing. |
| `{"focus": "#sel"}` | user | Focuses an element (warns if it can't take focus). |
| `{"scroll": "#sel", "top": 300, "left": 0}` | user | Scrolls an element, or `"document"` for the page scroller, and fires `scroll`. Result: the new offsets. |
| `{"scriptClick": "#sel"}` | page | `element.click()` (untrusted). |
| `{"dispatchClick": "#sel"}` | page | `dispatchEvent(new MouseEvent("click"))` (untrusted). |
| `{"call": "app.render", "args": [...]}` | host | Calls a function on the page's window, like `Документ.defaultView.app.render(...)`. Dotted paths are resolved. `{"$undefined": true}` stands for `Неопределено` passed as `undefined`. Result: the returned value. |
| `{"getElementById": "id"}` | host | Snapshot of a node (tag, class, value, display, text, rect, scrollTop), or `missing-node`. |
| `{"setInnerHTML": {"id", "html"}}`, `{"setValue": {"id", "value"}}`, `{"setClassName": {"id", "value"}}`, `{"setStyleDisplay": {"id", "value"}}` | host | The DOM writes measured as working from BSL. Like real host writes, they fire no `input`/`change` events. |
| `{"replaceDocument": {"html": "..."}}` or `{"file": "path"}` | host | Replaces the document. This starts a new generation and fires DocumentComplete again. |
| `{"resize": "480x700"}` | — | Changes the field size (`"480"` keeps the height). Use it to cross a media-query breakpoint. |
| `{"wait": 100}` | — | Waits, in ms. |
| `{"snapshot": "label"}` | — | Records control values, focus/selection and scroll offsets. |
| `{"screenshot": "out.png"}` | — | Saves a screenshot. |

After each top-level step, the run waits for all host reactions to finish. Add `"async": true` to a step to carry on straight away. Use it for a user who acts while the "server" is still busy, or a response that arrives after the document was replaced.

### Saved values: `as` and `vars`

Add `"as": "name"` to any step to keep its result: a `call` keeps the returned value, and other steps keep their result object. Later steps and reactions refer to it as the exact string `"$name"`. `vars` sets initial values. This lets a scenario model the usual re-render loop:

1. `{"call": "app.getState", "as": "state"}` before the replacement;
2. `{"replaceDocument": …}`;
3. `onDocumentComplete` calls `app.render` with `"$state"`.

Reactions run with the values current at the time they run.

### Test data: `data`, `$json`, `--sweep`

The module doesn't generate data. You bring it, and the scenario passes it to the page at the size you ask for:

```json
{
  "data": { "rows": "rows.json", "big": "make-rows.mjs" },
  "vars": { "count": 1000 },
  "onDocumentComplete": { "steps": [ { "call": "app.render", "args": [ { "$json": "rows", "count": "$count" } ] } ] }
}
```

- **Sources:** a `.json` file, a `.mjs` module whose default export is `(count) => data`, or an inline array or object. Paths resolve against the scenario file. `--data name=path` (CLI) or `data` (MCP) adds or overrides sources.
- **References:**
  - `{"$json": "rows", "count": n}` becomes a JSON **string**, which is what BSL passes over the bridge.
  - `{"$data": …}` passes the value itself.
  - With `count`, an array source is cut or repeated to `n` items (repeats get a `_copy` field), and a module is called with `n`.
- **Sweep:** `--var count=5000` sets one size. `--sweep count=100,1000,10000` runs the whole scenario once per value and prints a table of timings per size. If page-function time per item grows more than 2× between the smallest and largest size, it adds `run.superlinear`: something in the page does per-item work that grows with the data, such as `innerHTML +=` or layout reads in a loop.

### Performance

Every run has a `performance` section:
- `loads`: `DOMContentLoaded` and `load` time per document generation.
- `calls`: script and forced-layout time of each page-function call, measured inside the page, plus the host round trip.
- `steps`: wall time of each top-level step, including simulated server delays.
- `stalls`: times the page's main thread was busy for 50 ms or more, with what was running.

Calls and stalls at or above `--slow-ms` (default 300) give `run.slowCall` / `run.mainThreadStall`. A `DOMContentLoaded` over a second gives `run.slowLoad`.

These are **emulator timings**: Playwright WebKit on this machine, a modern engine. 1C's V8WebKit is older and usually slower. Use the numbers to compare data sizes and page versions, and to find where the page hangs, not as the time a user will see in 1C.

### Reactions

`onDocumentComplete` runs for every document generation. `onClick.<action>` runs when OnClick delivers a handled action (`"*"` matches any action). `delayMs` simulates a server round trip. Reactions run one at a time, like BSL client code. In `onClick` reaction steps, the strings `"$action"`, `"$payload"` and `"$href"` are replaced with the event's values.

### Paths

- **From a scenario file** (`--scenario s.json`): relative paths in `replaceDocument.file` and `screenshot` resolve against the **scenario file's folder**.
- **From an inline scenario** (MCP `run_page`): they resolve against the page's folder when the page is given by `path`. With inline `html` they resolve against the server's working directory.

## What the report contains

`report.host` holds:
- `config` (the options as given), `clickPolicy` (what applies) and `measuredFromProfile`
- `assumptions`
- `generations`
- click counts
- `trace`, an ordered list of `{ t, generation, type, ... }`, with these types:
  - `load-document`, `replace-document`, `domcontentloaded` and `load` (reported by the page itself, in page order), `document-ready`, `DocumentComplete` (`timing`, `source`: measured | assumed, `loadAlreadyFired`)
  - `click` (`kind`: `pointer` | `keyboard` | `script`, `nested`, `delivered`, `handled`, `action`, `payload`) and `OnClick` (`standardProcessing`)
  - `reaction-start` / `reaction-end`, `call` (`outcome`: `ok` | `missing-function` | `page-exception` | `host-error`)
  - `getElementById`, `set`, `focus`, `snapshot`, `navigation`, `step`, `stall`

Issues the host adds:

| ID | Severity | When |
| --- | --- | --- |
| `run.documentLost` | error | A link click was left to standard processing; in the measured profile this navigates the field away and the page is lost. |
| `run.loadedAsUrl` | error | The string has no `<html`, so the field loaded it as a URL and shows an error page (`stringWithoutHtmlTag`). |
| `run.callMissingFunction` | error | The host called a page function that doesn't exist in the current generation. |
| `run.callException` | error | A page function threw. |
| `run.reactionFailed` | error | A reaction step failed (e.g. a selector wasn't found). |
| `run.callNonPrimitiveResult` | warning | A page function returned an object. Return primitives or a JSON string. |
| `run.unprovenClick` | warning | A keyboard, nested or scripted click on a `data-action` anchor was delivered or dropped by assumption. |
| `run.unhandledAction` | warning | OnClick got an action the host doesn't handle, so navigation went ahead. |
| `run.hostMissingNode` | warning | The host looked up or wrote a node that doesn't exist. |
| `run.navigatedAway` | warning | A link navigated the field away from the document. |
| `run.slowCall` | warning | A page-function call took `--slow-ms` or more (script + layout). |
| `run.mainThreadStall` | warning | The page's main thread was busy for `--slow-ms` or more. |
| `run.slowLoad` | warning | A document took over a second to reach `DOMContentLoaded`. |
| `run.superlinear` | warning | (sweep) Time per item grew more than 2× across the sweep. |
| `run.focusNotApplied` | warning | A `focus` or `press … on` target couldn't take focus. |
| `run.sameHtmlNoReload` | warning | A replacement set the string the field already has, so nothing reloaded (`sameHtml`). |
| `run.callBeforeReplace` | warning | A reaction called the page (or touched the DOM) after its own `replaceDocument`; that reached the old document (`replaceTiming`). Do it in `onDocumentComplete`. |
| `run.staleReaction` | info | A reaction from an older document generation ran after replacement. The page must ignore it. |

## Example

The examples ship with the package, in its `fixtures/host/` folder. In a clone:

```
# Bridge round trip. The missing-function and missing-node issues are deliberate checks.
node dist/cli.js run fixtures/host/bridge.html --scenario fixtures/host/bridge.scenario.json --format text
# Expected failure: an action the handler doesn't recognise loses the document in 8.3.27 (run.documentLost).
node dist/cli.js run fixtures/host/bridge.html --scenario fixtures/host/unhandled-link.scenario.json --format text
```

[`fixtures/host/rows.mjs`](../fixtures/host/rows.mjs) is an example test-data module.
