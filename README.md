# 1C-HTML_Engine-AgentModule

Constraints, and later a linter and an emulator, for HTML shown in the **1C:Enterprise HTML Document Field** (`Поле HTML-документа`), built so AI agents can follow them.

Give your agent a link to this repository. It should start with [AGENTS.md](AGENTS.md).

| Path | What |
| --- | --- |
| [AGENTS.md](AGENTS.md) | Rules and workflow for agents |
| [catalog/features.json](catalog/features.json) | Tracked features, detectors, fallbacks |
| [profiles/](profiles/) | Measured results per platform build / client |
| [docs/reference.md](docs/reference.md) | Engineering background and sources |
| [docs/scenarios.md](docs/scenarios.md) | Mock 1C host scenario format |
| [docs/probe.md](docs/probe.md) | Measuring a real 1C client with the probe |
| [probe/](probe/) | Probe page and 1C form module |
| [skills/1c-html/SKILL.md](skills/1c-html/SKILL.md) | Claude Code skill wrapper |
| [src/](src/) | `onec-html` CLI, linter and emulator |
| [fixtures/](fixtures/) | Test pages |
| [PLAN.md](PLAN.md) | Roadmap |

## Linter

Requires Node 20+.

```
npm install                       # also builds dist/
node dist/cli.js lint page.html   # text on a terminal, JSON when piped
node dist/cli.js lint page.html --profile win-x64-8.3.25.1286-baseline --format json --fail-on warning
node dist/cli.js profile list
node dist/cli.js profile show
```

Severity: `fail` → error; `degraded` / `not-tested` → warning; any non-`pass` JS syntax → error, because a parse failure kills the whole script. A use inside `try { }` or a feature check drops one level. For APIs whose access itself throws (storage), only `try` counts. Features 1C documents but that haven't been measured are reported as info.

## Emulator

```
npx playwright install webkit                       # once, about 60 MB
node dist/cli.js run page.html --screenshot page.png
node dist/cli.js run page.html --mode template      # serve the page's folder so relative assets load
node dist/cli.js run page.html --raw                # same run without the simulation layer
node dist/cli.js run page.html --browser chromium   # second baseline (npx playwright install chromium)
node dist/cli.js run fixtures/host/bridge.html --scenario fixtures/host/bridge.scenario.json --format text
```

With `--scenario`, a mock 1C host fires `ДокументСформирован`, turns `data-action` anchor clicks into `OnClick`, and plays user steps and BSL-like reactions: page-function calls, DOM writes and document replacement. It records an ordered trace. See [docs/scenarios.md](docs/scenarios.md).

`run` loads the page in Playwright WebKit with the profile's viewport and simulations, blocks requests to other hosts, and reports document mode, uncaught errors, console output, horizontal overflow, simulation events and the lint summary. Results are **simulated**: Playwright WebKit is a modern engine, not 1C's V8WebKit.

## Probe (measuring real 1C)

```
node dist/cli.js probe build                 # needs 1C:Enterprise installed (training edition works)
node dist/cli.js probe run                   # automatic checks in the thin client
node dist/cli.js probe run --manual          # plus click tests you perform
node dist/cli.js probe import build/probe/report-auto.json build/probe/report-manual.json
```

This writes measured profiles to `profiles/`. The default profile, `win-x86-8.3.27.1508-thin`, was produced this way. See [docs/probe.md](docs/probe.md).

## Development

```
npm test           # linter tests (node:test)
npm run validate   # catalog/profile schema and consistency
npm run typecheck
```
