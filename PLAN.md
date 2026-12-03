# Plan: 1C HTML Engine agent module

Status: draft for discussion (2026-12-02). Source material: [docs/reference.md](docs/reference.md).

## 1. Goal

A developer gives their AI agent a link to this repository. The agent should be able to:

1. **Learn the rules** — read one entry file and know what the 1C HTML Document Field does and does not support, for the client/platform build the developer targets.
2. **Check its work statically** — run a command over generated HTML/CSS/JS and get machine-readable findings ("`localStorage` throws in 8.3.25 Windows thin client", "optional chaining: not tested on this profile").
3. **Run it in an emulator** — load the page in a browser configured to behave like the field (quirks mode, viewport, storage blocked, date input downgraded, mocked BSL bridge), drive interactions, and get a trace + screenshot.
4. **Stay current** — the constraints come from versioned, measured profiles, not from prose that drifts. Real 1C measurements update the profiles; the docs, linter and emulator all read the same data.

Non-goals: pixel-perfect V8WebKit parity, running BSL, replacing a real 1C test run. Every output says what is *measured*, *simulated* or *unknown*.

## 2. Core idea: profiles are the single source of truth

```
real 1C client ──(probe kit)──► profiles/*.json ──► generated agent docs
                                        │          ──► static linter rules
                                        │          ──► emulator configuration
                                        └──────────► compatibility ledger
```

A **profile** describes one target: platform build, client kind, OS, renderer, source kind (generated string / template / URL), doctype and observed `compatMode`, viewport, and a list of feature results:

```json
{
  "id": "win-x64-8.3.25.1286-baseline",
  "platform": "8.3.25.1286", "client": "thin", "os": "windows-x64",
  "renderer": "V8WebKit (AppleWebKit/605.1 token)",
  "source": "generated-string", "compatMode": "BackCompat",
  "viewport": { "width": 641, "height": 759 },
  "features": {
    "js.api.localStorage":       { "status": "fail", "evidence": "SecurityError: The operation is insecure.", "probe": "storage@1" },
    "js.api.querySelector":      { "status": "pass", "probe": "dom-basic@1" },
    "js.syntax.optionalChaining":{ "status": "not-tested" },
    "html.input.date":           { "status": "degraded", "evidence": "type reports 'text'", "fallback": "text-with-validation" },
    "css.table.cellDisplayBlock":{ "status": "fail", "evidence": "cells stay side by side" },
    "bridge.onClick.anchor":     { "status": "pass" },
    "bridge.onClick.elementClick": { "status": "not-tested" }
  }
}
```

Statuses: `pass`, `fail`, `degraded`, `not-tested`, `blocked-by-host`. A JSON Schema validates them. The first profile is transcribed from the observed baseline in the reference doc and marked as *transcribed, needs fresh probe run*.

## 3. Components

| # | Component | What it is | Consumed by |
|---|---|---|---|
| A | **Agent instructions** | `AGENTS.md` (+ `CLAUDE.md` pointer, + Claude Code skill `skills/1c-html/SKILL.md`). Short rules, the workflow (write → lint → emulate → report), and a generated "constraints" section per profile. | Any agent that reads the repo |
| B | **Feature catalog** | `catalog/features.json`: every feature ID, what it means, how to detect it statically, how to probe it at runtime, recommended fallback. | Linter, probe kit, docs generator |
| C | **Profiles** | `profiles/*.json` + JSON Schema, one per measured target. | Everything |
| D | **Static linter** (CLI) | Parses HTML (parse5), CSS (postcss), inline/linked JS (acorn) → detects catalog features → looks them up in the chosen profile → JSON/SARIF/text report. | Agents, CI |
| E | **Emulator** (CLI + library) | Playwright WebKit (primary) and Chromium (secondary baseline) with a profile-driven *simulation layer* and a *mock host*. | Agents, CI, humans |
| F | **Probe kit** | A self-contained probe HTML page + a BSL form module/`.epf` external data processor. Run inside real 1C, it produces a profile JSON (page-side report + host-side report). | Maintainers, contributors |
| H | **Verify** (CLI + MCP) | `onec-html verify`: builds a small external data processor, runs the page in a real HTML document field of the installed 1C client, plays the same scenario with real BSL handlers and reports measured results plus a screenshot. New host behaviour it finds goes into the profiles, so `lint` and `run` follow it. | Agents with 1C installed, maintainers |
| G | **Fixtures & ledger** | The acceptance fixtures from the reference doc (bootstrap/reload, bridge round trip, focus across regeneration, responsive table, scrollers, controls). Ledger records expected vs. observed vs. simulated per target. | Regression tests |

### 3.1 Emulator details

**Loading modes** (match how 1C gets the HTML): `generated` (setContent-like, no origin), `template` (loopback HTTP serving assets), `url`. Doctype is preserved exactly; `compatMode` is recorded and compared to the profile.

**Simulation layer** (each toggle comes from the profile, is logged in the trace, and can be disabled with `--raw` for comparison):
- viewport size from profile;
- `localStorage`/`sessionStorage` getters throw `SecurityError` when the profile says `fail`;
- `<input type="date">` downgraded to `text` when profile says `degraded`;
- absence of APIs the profile marks `fail` (no global prototype patching beyond that);
- optional "strict syntax" mode: scripts that use syntax marked `fail`/`not-tested` are flagged before execution (via the linter), since we can't make modern WebKit reject syntax that V8WebKit might reject.

**Mock host** (models the BSL side):
- `host.setDocument(html)` → new document generation, fires `DocumentComplete` at a configurable point (before/after `load`) to exercise ordering bugs;
- `host.getElementById / callPageFunction(name, args)` with 1C-style value conversion (`Undefined`, `null`, `false`, `0`, empty string);
- `OnClick` emulation: intercepts real anchor clicks, exposes `Anchor`/`Href`/`data-*`, applies `StandardProcessing = False` for recognized actions, and marks scripted `element.click()`/`dispatchEvent` as **not proven** unless the profile says the real host emits OnClick for them;
- scripted handlers (JS or JSON fixture) that emulate the form's response: patch DOM or replace the document;
- trace: every bridge message with document revision, timing, suppressed navigation, console errors.

**CLI sketch**
```
onec-html lint page.html --profile win-x64-8.3.25.1286-baseline --format json
onec-html run  page.html --profile ... --mode generated --script scenario.json --screenshot out.png --trace out.json
onec-html profile list | show <id> | diff <a> <b>
onec-html docs build          # regenerate constraint sections in AGENTS.md / SKILL.md
```
Exit codes are agent-friendly (0 clean, 1 findings, 2 tool error). JSON output is the default for non-TTY.

**Later:** an MCP server wrapping `lint`, `run`, `profile show` so agents can call it as tools without shelling out.

### 3.2 Keeping it up to date

1. A maintainer (or community contributor) runs the probe kit in a real client → gets `profile.json` + raw transcript.
2. `onec-html profile import` validates it against the schema and the catalog, then diffs against the previous profile for that target.
3. PR adds/updates the profile; CI regenerates docs, re-runs fixtures, and fails if generated docs are stale.
4. New feature needed? Add it to the catalog with a static detector + runtime probe; it shows as `not-tested` everywhere until measured. Agents are told to treat `not-tested` as "avoid or provide a fallback".
5. Playwright version is pinned; bumping it re-runs the ledger so drift in our *emulator* is visible separately from drift in 1C.

## 4. Repository layout

```
AGENTS.md                 # entry point for agents (generated sections between markers)
CLAUDE.md                 # one line: see AGENTS.md
docs/profiles/            # generated per-profile tables (onec-html docs build)
src/docs.ts               # docs generator
src/mcp.ts                # MCP server (onec-html mcp)
.github/workflows/ci.yml  # typecheck, validate, docs check, tests
README.md                 # for humans
docs/reference.md         # engineering background (was 1C_HTML_ENGINE_REFERENCE.md)
catalog/features.json
profiles/schema.json
profiles/win-x64-8.3.25.1286-baseline.json
src/cli.ts                # onec-html command: lint, run, profile (docs later)
src/lint/                 # static linter (parse5, postcss, acorn)
src/emulator/             # Playwright harness, simulation layer (M2), mock 1C host + scenarios (M3)
test/
probe/page/probe.html     # self-reporting probe page
probe/1c/                 # BSL module / .epf source + instructions
fixtures/                 # acceptance fixtures + expected results
skills/1c-html/SKILL.md   # Claude Code skill wrapper
```

## 5. Milestones

| Milestone | Deliverable | Useful on its own? |
|---|---|---|
| **M0 — Instructions** (done: 2026-12-02) | `AGENTS.md` with hand-written rules from the reference, feature catalog v0, baseline profile transcribed. | Yes — agents already write safer HTML. |
| **M1 — Linter** (done: 2026-12-02) | `onec-html lint` with ~30 high-value detectors (storage, date input, modern syntax, table display tricks, `attachEvent`/`parentWindow`, external URLs, missing doctype decisions). | Yes — cheap, no browser needed. |
| **M2 — Emulator core** (done: 2026-12-02; generated + template modes, url mode without tests) | WebKit loader with 3 modes, simulation layer, screenshot + trace, `--raw` comparison. | Yes — visual and runtime check. |
| **M3 — Mock host + bridge fixtures** (done: 2026-12-02; focus-restore and responsive-table fixtures still to add) | DocumentComplete ordering, OnClick convention, page-function calls, regeneration + focus restore fixtures. | Yes — catches lifecycle bugs. |
| **M4 — Probe kit** (done: 2026-12-02; 8.3.27 thin client measured) | probe.html + BSL processor that emits a schema-valid profile; first fresh profile replaces the transcribed one. | Closes the loop with real 1C. |
| **M5 — Distribution** (done: 2026-12-02; `npx github:` install, Claude skill, MCP server, CI with docs check; 2026-12-03: portable Windows build without Node.js, release workflow; npm registry publish and Linux/macOS portable builds not done) | npm package (`npx`), Claude skill, MCP server, CI that checks generated docs. | Adoption. |
| **M6 — Verify in real 1C** (done: 2026-12-03; Windows thin client only, screenshot is the whole window) | `onec-html verify` / `verify_page`. Three measured host rules (`<html` required, same string doesn't reload, replacement loads after the handler) recorded in the 8.3.27 profiles and modelled by `lint` and `run`. | Yes — measured evidence instead of simulation. |

## 6. Decisions needed

1. **Implementation language** — proposed: TypeScript/Node (Playwright is first-class, `npx` install is one line for agents). Alternative: Python + Playwright.
2. **First target(s)** — proposed: Windows thin client 8.3.25 (the measured baseline). Then web client? 8.5.4 WebView2?
3. **Access to real 1C** for the probe kit — who runs it, which builds are available.
4. **Documentation language** — English only, or English + Russian.
5. **Distribution** — npm package vs. "clone and run" only; license.

## 7. Risks

- **False confidence**: modern WebKit/Chromium accept things V8WebKit rejects. Mitigation: linter flags `not-tested`/`fail` features before runtime; reports always separate measured vs. simulated.
- **Thin evidence**: one probe on one build. Mitigation: probe kit early (M4 could be pulled forward), `not-tested` as a first-class status.
- **Bridge semantics** cannot be verified without 1C. Mitigation: mock host is conservative (scripted clicks don't count as OnClick unless measured).
- **Over-engineering**: M0 + M1 already deliver most of the value for agents; each later milestone must stay optional.
