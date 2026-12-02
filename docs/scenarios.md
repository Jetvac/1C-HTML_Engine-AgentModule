# Mock 1C host scenarios

`onec-html run page.html --scenario s.json` puts a **mock 1C host** around the page. It stands in for the managed form: it fires `ДокументСформирован` (DocumentComplete), turns clicks on `data-action` anchors into `ПриНажатии` (OnClick), and plays a scenario. A scenario has user steps plus "BSL handler" reactions: calls to page functions, DOM writes, and document replacement. Everything it does goes into an ordered trace.

The mock host is a **model**. Anything 1C hasn't measured (ordering, which clicks reach OnClick, how values convert) comes from the `host` options and is listed under `assumptions` in the report. Test the variants your page must survive, then confirm in real 1C.

## File format

```json
{
  "description": "optional",
  "host": {
    "documentComplete": "load",
    "documentCompleteDelayMs": 0,
    "handledActions": "*",
    "scriptClicks": "drop",
    "unprovenClicks": "deliver",
    "replace": "navigate"
  },
  "onDocumentComplete": { "delayMs": 0, "steps": [ { "call": "app.render", "args": ["{\"items\":[]}"] } ] },
  "onClick": {
    "save": { "delayMs": 50, "steps": [ { "call": "app.applySaved", "args": ["$payload"] } ] },
    "*":    { "steps": [] }
  },
  "steps": [ { "click": "#save" }, { "snapshot": "after save" } ]
}
```

### `host` options

| Option | Values (default first) | Meaning |
| --- | --- | --- |
| `documentComplete` | `load`, `domcontentloaded`, `none` | When DocumentComplete fires. The real order relative to inline scripts and `load` is **not measured**. Run your page with each order it must survive. |
| `documentCompleteDelayMs` | `0` | Extra delay before DocumentComplete. |
| `handledActions` | `"*"` or `["save", …]` | Actions the BSL handler recognises. For these it sets `СтандартнаяОбработка = Ложь`, which cancels the link's navigation. Other anchors navigate normally. |
| `scriptClicks` | `drop`, `deliver` | Whether `element.click()` / `dispatchEvent()` reach OnClick. **Not measured**; the default is the conservative choice. |
| `unprovenClicks` | `deliver`, `drop` | Keyboard activation (Enter on a focused link) and clicks on an element nested inside the anchor. **Not measured.** |
| `replace` | `navigate`, `document-write` | How a document replacement happens. `navigate` gives a fresh document and window, so page globals are gone. `document-write` writes into the same window. Which one 1C does is **not measured**. |

When the profile records a status for `bridge.onClick.keyboard`, `bridge.onClick.nested` or `bridge.onClick.elementClick`, that status overrides these options (`pass` → deliver, `fail` → drop).

### Steps

Each step is an object with exactly one action key.

| Step | Who | What it does |
| --- | --- | --- |
| `{"click": "#sel"}` | user | Real mouse click (trusted event). |
| `{"press": "Enter", "on": "#sel"}` | user | Key press, optionally on a focused element. |
| `{"type": "text", "into": "#sel"}` | user | Types character by character. |
| `{"focus": "#sel"}` | user | Focuses an element. |
| `{"scriptClick": "#sel"}` | page | `element.click()` (untrusted). |
| `{"dispatchClick": "#sel"}` | page | `dispatchEvent(new MouseEvent("click"))` (untrusted). |
| `{"call": "app.render", "args": [...]}` | host | Calls a function on the page's window, like `Документ.defaultView.app.render(...)`. Dotted paths are resolved. `{"$undefined": true}` stands for `Неопределено` passed as `undefined`. |
| `{"getElementById": "id"}` | host | Snapshot of a node (tag, class, value, display, text, rect, scrollTop), or `missing-node`. |
| `{"setInnerHTML": {"id", "html"}}`, `{"setValue": {"id", "value"}}`, `{"setClassName": {"id", "value"}}`, `{"setStyleDisplay": {"id", "value"}}` | host | The DOM writes measured as working from BSL. |
| `{"replaceDocument": {"html": "..."}}` or `{"file": "path"}` | host | Replaces the document. This starts a new generation and fires DocumentComplete again. Paths are relative to the scenario file. |
| `{"wait": 100}` | — | Waits, in ms. |
| `{"snapshot": "label"}` | — | Records control values, focus/selection and scroll offsets. |
| `{"screenshot": "out.png"}` | — | Saves a screenshot. |

After each top-level step, the run waits for all host reactions to finish. Add `"async": true` to a step to carry on straight away. Use it for a user who acts while the "server" is still busy, or a response that arrives after the document was replaced.

### Reactions

`onDocumentComplete` runs for every document generation. `onClick.<action>` runs when OnClick delivers a handled action (`"*"` matches any action). `delayMs` simulates a server round trip. Reactions run one at a time, like BSL client code. In reaction steps, the strings `"$action"`, `"$payload"` and `"$href"` are replaced with the event's values.

## What the report contains

`report.host` holds:
- `config` and `clickPolicy`
- `assumptions`
- `generations`
- click counts
- `trace`, an ordered list of `{ t, generation, type, ... }`, with these types:
  - `load-document`, `replace-document`, `domcontentloaded`, `load`, `document-ready`, `DocumentComplete`
  - `click` (`kind`: `pointer` | `keyboard` | `script`, `nested`, `delivered`, `handled`, `action`, `payload`) and `OnClick` (`standardProcessing`)
  - `reaction-start` / `reaction-end`, `call` (`outcome`: `ok` | `missing-function` | `page-exception` | `host-error`)
  - `getElementById`, `set`, `focus`, `snapshot`, `navigation`, `step`

Issues the host adds:

| ID | Severity | When |
| --- | --- | --- |
| `run.callMissingFunction` | error | The host called a page function that doesn't exist in the current generation. |
| `run.callException` | error | A page function threw. |
| `run.reactionFailed` | error | A reaction step failed (e.g. a selector wasn't found). |
| `run.callNonPrimitiveResult` | warning | A page function returned an object. Return primitives or a JSON string. |
| `run.unprovenClick` | warning | A keyboard, nested or scripted click on a `data-action` anchor was delivered or dropped by assumption. |
| `run.unhandledAction` | warning | OnClick got an action the host doesn't handle, so navigation went ahead. |
| `run.hostMissingNode` | warning | The host looked up or wrote a node that doesn't exist. |
| `run.navigatedAway` | warning | A link navigated the field away from the document. |
| `run.staleReaction` | info | A reaction from an older document generation ran after replacement. The page must ignore it. |

## Example

[`fixtures/host/bridge.scenario.json`](../fixtures/host/bridge.scenario.json) exercises the round trip on [`fixtures/host/bridge.html`](../fixtures/host/bridge.html):

```
node dist/cli.js run fixtures/host/bridge.html --scenario fixtures/host/bridge.scenario.json --format text
```
