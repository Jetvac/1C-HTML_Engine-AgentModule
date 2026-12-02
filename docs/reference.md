# 1C:Enterprise HTML Document Field

Engineering reference for developing a local preview and compatibility harness. The examples describe generic managed forms and synthetic data. Use the recommendations as starting points and revise them when measurements from the target client disagree.

## How to read the evidence

- **Documented** means the vendor describes a capability or limitation for a named client or release. Check the installed platform's Syntax Assistant and release notes for exact API signatures and availability.
- **Observed** means a capability probe returned a result in one client. Treat that result as a reproducible baseline for the same environment and document-loading method.
- **Harness guidance** means a suggested implementation or test. Label simulated behavior as simulated and record where it diverges from a real client.
- Record the platform build, client kind (thin, thick, web, mobile client, or mobile platform), OS, configuration compatibility mode, renderer/runtime, source kind (generated string, template, or URL), doctype and actual `document.compatMode`. For layout comparisons also record viewport in CSS pixels, zoom, device pixel ratio, font availability and locale. Use `unknown` when the evidence is missing.

## Platform model

A managed form can bind an HTML Document Field (`Поле HTML-документа`) to a string form attribute. The string can contain HTML or a navigation reference. HTML can be assembled by application code or obtained from a template. The host can access the document's DOM and subscribe to field events on supported clients. The field, the browser document and the form/server data have independent lifecycles. [1C HTML documents overview][1c-html] · [1C Developer Guide, form fields][1c-fields]

| Target | Documented behavior or verification boundary |
| --- | --- |
| Historical Windows native client | The pre-transition implementation used Internet Explorer's COM DOM. Retain `parentWindow`, `attachEvent` or `fireEvent` compatibility only if a real supported target needs it. |
| Windows native client, 8.3.14.1565 transition | 1C replaced IE with its bundled WebKit for HTML fields and several other surfaces. The field's `Документ` (`Document`) changed from a COM object to `ВнешнийОбъект` (`ExternalObject`) and the available DOM changed. The default Windows browser is an unreliable way to infer the embedded engine. |
| Linux/macOS native clients | The migration announcement describes these clients as already using WebKit, potentially different versions. Match the actual build, OS and font environment when reproducing differences. |
| Web client | The browser runs the client. The 8.3.23 guide documents restrictions for URL-loaded pages, including unavailable `DocumentComplete`, `OnClick`, Print and Save for a different hostname. It recommends infobase-hosted content when field events are required. Embedding policy can also block an external site. Probe the actual source and mode even when a URL looks same-origin. |
| Mobile | Treat the native mobile platform, mobile client and a web client in a mobile browser as distinct targets. For example, 8.3.13 release notes document mobile application support for `Document` and for `Document`/`Href` on click event data. That entry establishes those specific members, not desktop parity. |
| Windows, 8.5.4 | 1C announces WebView2 support for the HTML document field on Windows 10 and later. The announcement does not specify enough to assume which engine a particular form selects or that its BSL bridge has identical semantics. Record the active renderer and runtime. An Evergreen WebView2 runtime can change independently of the application. |

Sources for the matrix: [8.3.14.1565 release notes][1c-8314], [WebKit migration announcement][1c-webkit], [8.3.23 web client specifics][1c-web], [8.3.13.1690 release notes][1c-8313], [8.5.4 release overview][1c-854] and [Microsoft WebView2 runtime documentation][webview2].

Some older guides give broad warnings about stateful scripts, SVG, `parentWindow` and clicks. A later client may demonstrate a usable subset. Keep the warning as a portability concern and test the particular feature, element and access direction. [1C Developer Guide, form fields][1c-fields] · [1C Developer Guide, cross-platform HTML][1c-cross]

## Host bridge and document lifecycle

### BSL to HTML

- Treat direct DOM access as a client operation. A typical native-client path is `Items.<field>.Document.getElementById(...)` (Russian BSL `Элементы.<поле>.Документ.getElementById(...)`). Reacquire the document and nodes after replacement. Missing document, missing node and unavailable bridge member are distinct outcomes.
- On targets that expose `document.defaultView`, a client BSL handler can call a named function exposed on that window. `parentWindow` is a historical IE path. Put a small explicit API on the page rather than depending on module-local bindings being visible to BSL. Probe argument and result conversion, including `Undefined`, `null`, `false`, `0`, Unicode and empty strings.
- Primitive arguments or a JSON string form a practical portable boundary. Define the wire representation for dates, identifiers and values that need more precision than a JavaScript number. Verify complex-object interoperability separately if required. The 1C developer article demonstrates DOM writes and invoking page functions and describes cross-client limitations of exchanging native 1C objects. [1C developer example][1c-js]
- `DocumentComplete` (`ДокументСформирован`) is a candidate for host-to-page initialization. Probe its order relative to inline scripts, `DOMContentLoaded`, `load`, template assets and layout readiness. If the callback is missing or can arrive before application initialization, test a page-ready handshake where feasible. Make initialization and restoration idempotent and distinguish successive document generations.

### HTML to BSL

A common application convention uses a dedicated anchor carrying an action and payload (for example `data-action` and `data-payload`). A handler wired to `OnClick` (`ПриНажатии`) reads the event data and consumes recognized actions. Where supported, inspect the event's `Anchor`/`Href` and cancel standard navigation with `StandardProcessing = False` for a handled bridge action. This describes a convention. An arbitrary `data-*` attribute or DOM `click` listener does not itself call BSL. [1C web client event availability][1c-web]

- Test physical anchor clicks, a click on a nested element, keyboard activation, `element.click()` and synthetic `dispatchEvent()` separately. A JavaScript event observed in the page says nothing about whether the native field emitted `OnClick`. Capture the actual event object and handler order on the target before modeling them.
- Snapshot payloads at dispatch and validate action names, types and data on the host. Preserve real link behavior for links the application does not handle. Use explicit acknowledgement or a render revision for operations that can fail or arrive late. Treat navigation, script errors and rejected application commands as separate cases.
- Allow only trusted page content to use a bridge with host privileges. Use inert text insertion for untrusted strings and context-appropriate escaping for HTML, attributes and embedded JSON. Avoid arbitrary code evaluation or exposing whole form objects. A browser-side mock may use a callback or frame messages internally. Those are harness implementation details unless the real host exposes an equivalent API.

### Patch, replace and restore

Prefer patching for interactions that only affect a small part of a document, provided the authoritative state is kept in sync. A full replacement path is important for testing regeneration and reset. Capture only the state meant to survive (for example a stable focus key, selection/caret, and scroll offsets of named containers). Keep it in the form or transfer it in the next render payload. Ordinary in-page variables, DOM nodes and timers belong to a document generation.

For commit-and-advance inputs, the sequence worth testing is: commit once, let the host update the form, wait for the corresponding document to be ready, resolve the next visible and enabled target in the new layout, then restore focus. Verify stability after pending keyboard, blur/change and debounce callbacks. Include failed validation, held Enter with `keyup` landing in another document, responsive view changes and a later deliberate user click. Avoid an old response reclaiming focus from a newer action. Trace the actual host's ordering before encoding a special case.

## Observed baseline: Windows x64, platform 8.3.25.1286

One probe reported the `AppleWebKit/605.1 ... V8WebKit` user-agent tokens and `document.compatMode = "BackCompat"`. `documentMode` was reported as `null`. The report did not identify thin vs. thick client, the DOM wrapper implementation details, compatibility mode or origin policy. `AppleWebKit/605.1` is an identification token, not a feature/version map for JavaScript, and `BackCompat` identifies quirks mode for the loaded document, not a permanent engine setting. [DOM Standard, `compatMode`][dom-compat]

| Area | Observed result | How to use it |
| --- | --- | --- |
| Host-side DOM | Document accessible. `getElementById`, writes to `div.innerHTML` and `tbody.innerHTML`, input `.value`, `className`, `style.display`, geometry reads and scroll reads succeeded. | Good first bridge fixtures. Collection indexing, return-value conversion and additional DOM members need independent checks. |
| In-page JS and DOM | `querySelector`, `querySelectorAll`, `addEventListener`, JS event dispatch, `JSON`, `requestAnimationFrame`, `matchMedia`, `getComputedStyle`, `classList`, `dataset`, `getElementsByClassName`, `getBoundingClientRect`, `textContent`, `innerText`, data attributes, `tbody.innerHTML`, `insertAdjacentHTML` worked or were detected by their individual checks. `attachEvent` was absent. | Keep presence, operation and round-trip tests separate. None of these establishes support for every ES syntax feature or native host callback. |
| CSS | Basic Flexbox, Grid and inline-block layout probes passed. A `border-box` fixture measured 100 CSS px in `offsetWidth`. A border-radius property probe passed. | Start with the simplest layout that meets the need. Probe gaps, shrink/min-width, intrinsic sizing, wrapping and nested overflow only where used. A property probe does not verify painted output. |
| Table reflow | Changing cell display to `block` in one table fixture left the cells side by side, with the same bounding rectangles before and after. | Reproduce using the same DOM, CSS and document mode. Compare computed style and rectangles before concluding whether a rule failed to apply or failed to produce the desired layout. An independent narrow layout can be a fallback if verified. |
| Viewport and breakpoints | Initial HTML-field viewport measured 641 x 759 CSS px. Width queries around 590, 720, 1040, 1240 and 1550 px passed at sampled widths 20 px below and above. | These are probe inputs and an example viewport. Add exact boundary tests and distinguish the field viewport from the top-level window. |
| Scrolling and positioning | An explicit overflow container reached `scrollTop = 100` with `clientHeight = 50`, `scrollHeight = 300`. Document scrolling gave `body.scrollTop = 200`, `documentElement.scrollTop = 0`. A fixed element remained at top 10 px in that test. | Measure both document roots and explicit scroll containers. Test fixed inside transformed ancestors, popup clipping and long content independently. |
| Native controls | A requested date input reported `.type === "text"`. Number input reported `number`. Placeholder, `readOnly`, `maxLength` and disabled select checks passed. Disabled styling reported lowered opacity and a WebKit text fill color. | Use a validated text/date fallback where the native date control is unavailable. Test number editing, paste, decimal separators, validation and keyboard behavior separately from type recognition. |
| Storage | Attempts to access both local and session storage reported `The operation is insecure.` The `window.name` test passed. | Model storage as inaccessible for this profile where relevant. The error alone does not distinguish an opaque origin from a host/policy restriction. `window.name` access does not prove it survives document replacement. |
| Assets | Inline SVG, CSS SVG data URI and a data-URI image passed their respective probes. | Establish asset loading and rendering separately. Probe the actual URL scheme, sizing, type, encoding and policy. |

This baseline is an anonymized summary of a diagnostic transcript. The transcript contained paste artifacts. Use the measured outcomes as test cases and produce a fresh, machine-readable profile before relying on them as a golden fixture.

## Compatibility choices worth testing

- **Document mode and HTML validity.** Preserve the fixture's original doctype, including its absence when reproducing `BackCompat`. For new documents, compare with `<!doctype html>` and verify `compatMode` inside the host before migrating existing markup. Correct invalid table structures in a separate experiment. Test the final generated document with asset references and valid placeholder values, including empty and long text. [DOM Standard][dom-compat] · [HTML parsing specification][html-parsing]
- **Geometry and scrolling.** `getBoundingClientRect()` returns viewport-relative coordinates. Negative offsets can be expected for offscreen fixtures. Record `window.innerWidth`, root and body `clientWidth`, scroll positions, and measured rectangles. `document.scrollingElement` is useful when available. Make the actual scroller and layout visibility explicit and compare within justified pixel tolerances. [CSSOM View][cssom]
- **Origins and resources.** Generated HTML, `file:`, loopback HTTP, internal references and external URLs can behave differently. Match the source mode when testing relative URLs, `baseURI`, cookies/storage, iframe embedding, CORS or fetch. Confirm font, SVG, image, audio and download capabilities separately. Opening the same markup in a different origin changes what the test says about runtime behavior. [HTML Standard, Web Storage][storage] · [1C web client specifics][1c-web]
- **Storage and identity.** Test getter access, write, read and removal within a guarded probe. Use host-owned state when persistence is needed across replacements. `window.name` names a browsing context and may reset on navigation. If used as a temporary compatibility mechanism, verify its lifetime and keep sensitive data out of it. [HTML Standard, Web Storage][storage] · [HTML Standard, `window.name`][window-name]
- **JavaScript and CSS feature detection.** A passing API check is a narrow signal. Check syntax loading with representative scripts, then exercise the actual behavior. Useful candidates include ES modules, optional chaining, promises, observer APIs, CSS variables, `@supports` and flex `gap` when the application uses them. Parse errors need external capture or separate scripts even when a page can report runtime errors. Apply transpilation or a fallback only for features required on supported targets.
- **Input and accessibility.** Exercise genuine keyboard interaction, focus movement, blur/change, selection, IME composition, mouse and touch. Synthetic DOM events can miss default actions and host integration. Keep `readonly`, `disabled`, CSS visibility and focusability distinct. Where duplicate responsive views are necessary, use stable shared data keys, unique DOM IDs, one state model and one interactive view at a time. [HTML input behavior][html-input] · [DOM event dispatch][dom-events]
- **Printing.** The field's Print and Save commands have client-specific limitations. A browser print preview can help validate print CSS, pagination and clipping. Verify PDF output and inclusion of all desired rows in the actual target when printing is in scope. [1C User Guide, HTML document field][1c-user] · [1C web client specifics][1c-web]

## A practical emulator design

1. **Render in a real browser engine.** Start with a pinned Playwright WebKit build for a WebKit-oriented preview. A Chromium run is useful as a second baseline and as an approximation for a separately identified WebView2 target. Playwright's WebKit comes from newer upstream sources and does not guarantee embedded V8WebKit parity. An ordinary Chromium tab likewise gives no evidence about the native WebView2 host bridge. Use DOM-only test doubles for reducers, serialization and isolated DOM-independent checks. [Playwright browser documentation][playwright]
2. **Model the smallest useful host contract.** Load deterministic rendered HTML from a template and sanitized fixtures. Simulate bridge command receipt, a response, an in-place patch, document replacement and a readiness event where used. Keep business behavior in fixtures or explicitly modeled handlers. Expose traces for payload, document revision, timing, suppressed navigation and errors.
3. **Separate loading scenarios.** A loopback HTTP preview is convenient for assets. Add a distinct generated-document scenario for origin and lifecycle differences. Playwright's `page.setContent()` uses `document.write()` semantics. Use navigation or recreation in a separate case when testing a fresh browsing context, origin changes or `window.name` lifetime. Use a disposable context for local content, with network access limited to needed fixture resources. [Playwright `page.setContent()`][set-content]
4. **Separate renderer observations from compatibility rules.** A profile can record `pass`, `fail`, `not-tested` and `blocked-by-host`, with test inputs and raw measurements. Avoid globally spoofing the user agent or patching browser prototypes to force differences. If a distinct simulation mode deliberately injects an unsupported API or lifecycle fault, log that assumption and keep the unmodified-browser run available for comparison.
5. **Compare against real 1C.** Run the same minimal HTML fixtures inside a real test form and from the preview harness. Collect one page-side report plus a host-side report. Include request IDs, load strategy, actual viewport, initial/final focus, scroll and selection, computed styles, console errors and host exceptions. Use screenshot comparisons for appearance and assertions for behavior. Maintain a small ledger of expected, observed and simulated differences per target.

### Suggested acceptance fixtures

| Fixture | What to compare |
| --- | --- |
| Bootstrap and reload | Initial and replacement document IDs, DOM access, page readiness, host event count, wiring recreated once and old results ignored. |
| Bridge round trip | Real and scripted click separately, no anchor, recognized/unrecognized actions, Unicode and punctuation, cancellation of standard navigation, command rejection and duplicate delivery. |
| Focus across regeneration | Real key sequence, one commit, disabled and hidden fields skipped, selection restored when supported, deliberate subsequent input retained after delayed callbacks. |
| Responsive table and popup | Bounds below/at/above relevant queries, computed table cell display and actual stacking, long text, overflow, popup placement, each control represented once in the interactive view. |
| Scrollers and fixed elements | Root/body and a nested scroller, viewport restoration, target bounds before/after scrolling, and actual scroll ownership. |
| Controls and resources | Date fallback, numeric/decimal text, paste, disabled state, SVG and data URIs, fonts, storage with read and write, and missing-asset behavior. |

A useful first release can render representative forms, exercise narrow bridge actions and catch known regressions locally. Claims about exact rendering, event delivery or compatibility with new clients require an actual 1C run. If a browser test and the target disagree, reduce the feature to a minimal fixture before adding a workaround or broadening a profile.

[1c-html]: https://v8.1c.ru/platforma/html-dokumenty/
[1c-fields]: https://1c-dn.com/download-trial/files/guides/developer_guide.pdf#page=582
[1c-cross]: https://1c-dn.com/download-trial/files/guides/developer_guide.pdf#page=1960
[1c-8314]: https://downloads.v8.1c.ru/content/Platform/8_3_14_1565/1cv8upd_8_3_14_1565.htm
[1c-webkit]: https://wonderland.v8.1c.ru/blog/perevod-klientskikh-prilozheniy-dlya-windows-na-ispolzovanie-webkit-optimizatsiya-otobrazheniya-html/
[1c-web]: https://kb.1ci.com/1C_Enterprise_Platform/Guides/Developer_Guides/1C_Enterprise_8.3.23_Developer_Guide/Appendix_6._System_behavior_specifics_in_different_modes/6.4._Web_client_specifics/
[1c-8313]: https://downloads.v8.1c.ru/content/Platform/8_3_13_1690/1cv8upd_8_3_13_1690.htm
[1c-854]: https://v8.1c.ru/platforma/news/novoe-v-platforme-8-5-4/
[1c-js]: https://1c-dn.com/blog/interaction-between-the-1c-platform-and-javascript/
[1c-user]: https://v8.1c.ru/upload/static/instrukciya-po-ehkspluatacii-v8.pdf#page=42
[webview2]: https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/evergreen-vs-fixed-version
[dom-compat]: https://dom.spec.whatwg.org/#dom-document-compatmode
[dom-events]: https://dom.spec.whatwg.org/#dispatching-events
[html-parsing]: https://html.spec.whatwg.org/multipage/parsing.html
[html-input]: https://html.spec.whatwg.org/multipage/input.html
[cssom]: https://www.w3.org/TR/cssom-view-1/
[storage]: https://html.spec.whatwg.org/multipage/webstorage.html
[window-name]: https://html.spec.whatwg.org/multipage/nav-history-apis.html#dom-name
[playwright]: https://playwright.dev/docs/browsers#webkit
[set-content]: https://playwright.dev/docs/api/class-page#page-set-content
