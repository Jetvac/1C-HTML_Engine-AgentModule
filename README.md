# 1C-HTML_Engine-AgentModule

Constraints, a linter, an emulator and a probe for HTML shown in the **1C:Enterprise HTML Document Field** (`Поле HTML-документа`), built so AI agents can follow them.

Give your agent a link to this repository. It should start with [AGENTS.md](AGENTS.md).

| Path | What |
| --- | --- |
| [AGENTS.md](AGENTS.md) | Rules and workflow for agents |
| [catalog/features.json](catalog/features.json) | Tracked features, detectors, fallbacks |
| [profiles/](profiles/) | Measured results per platform build / client |
| [docs/profiles/](docs/profiles/README.md) | The same profiles as readable tables (generated) |
| [docs/reference.md](docs/reference.md) | Engineering background and sources |
| [docs/scenarios.md](docs/scenarios.md) | Mock 1C host scenario format |
| [docs/verify.md](docs/verify.md) | Running a page in real 1C (`verify`) |
| [docs/probe.md](docs/probe.md) | Measuring a real 1C client with the probe |
| [probe/](probe/) | Probe page and 1C form module |
| [docs/agents.md](docs/agents.md) | Setting up Claude Code, Codex, Cursor, VS Code, Windsurf/Devin |
| [integrations/](integrations/) | Rule files for your 1C project: `AGENTS.md` section, Cursor rule |
| [skills/1c-html/SKILL.md](skills/1c-html/SKILL.md) | Skill (Claude Code, Codex) |
| [src/](src/) | `onec-html` CLI, linter and emulator |
| [fixtures/](fixtures/) | Test pages |
| [PLAN.md](PLAN.md) | Roadmap |

## Without Node.js (portable build)

Windows: download `onec-html-win-x64.zip` from [Releases](https://github.com/Jetvac/1C-HTML_Engine-AgentModule/releases) and unpack it anywhere. It contains `onec-html.exe` with Node.js built in, the app, Playwright and the WebKit build (about 105 MB zipped, 290 MB unpacked). Nothing else is downloaded or installed.

```
onec-html.exe lint page.html
onec-html.exe run page.html --scenario page.scenario.json
onec-html.exe preview page.html
claude mcp add onec-html -- "C:\Tools\onec-html-win-x64\onec-html.exe" mcp
```

Every command below works the same way with `onec-html.exe` in place of `node dist/cli.js`. The rules and docs are inside, in `app/`. Windows may warn on first start because the executable isn't code-signed.

To build it yourself (Node.js 25.5+ needed on the build machine only): `npm ci && npm run build:portable`. The result is in `build/portable/`. The archive is for the OS it is built on; Linux and macOS builds aren't published yet.

## Linter

Requires Node 20+ (or the portable build above).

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
node dist/cli.js install-browser                    # once, about 60 MB (the WebKit build this package needs)
node dist/cli.js run page.html --screenshot page.png
node dist/cli.js run page.html --mode template      # serve the page's folder so relative assets load
node dist/cli.js run page.html --raw                # same run without the simulation layer
node dist/cli.js run page.html --browser chromium   # second baseline (install-browser chromium)
node dist/cli.js run fixtures/host/bridge.html --scenario fixtures/host/bridge.scenario.json --format text   # bridge round trip; the missing-function and missing-node issues are deliberate
node dist/cli.js run fixtures/host/bridge.html --scenario fixtures/host/unhandled-link.scenario.json  # expected failure: run.documentLost
node dist/cli.js run page.html --scenario s.json --data rows=rows.json --sweep count=100,1000,10000  # timings per data size
node dist/cli.js preview page.html                  # visible window for a person; reloads when the file is saved
```

With `--scenario`, a mock 1C host fires `ДокументСформирован`, turns `data-action` anchor clicks into `OnClick`, and plays user steps and BSL-like reactions: page-function calls, DOM writes and document replacement. It records an ordered trace. See [docs/scenarios.md](docs/scenarios.md).

`run` loads the page in Playwright WebKit in a 641×759 field (`--viewport 480x700` for another size) with the profile's simulations, blocks requests to other hosts, and reports document mode, uncaught errors, console output, horizontal overflow, simulation events and the lint summary. Results are **simulated**: Playwright WebKit is a modern engine, not 1C's V8WebKit.

## Verify (the page in real 1C)

```
node dist/cli.js verify page.html --scenario s.json --screenshot 1c.png   # needs 1C:Enterprise on this machine (the training edition works)
```

Runs the page in a real HTML document field: it opens the thin client with a small processor (built once and cached), sizes the field to `--viewport` (default 641×759), and plays the same scenario as `run`. The report is `run`'s shape with measured results: page errors, console, `OnClick` / `ДокументСформирован`, call results with 1C types, timings and a screenshot of the 1C window. See [docs/verify.md](docs/verify.md).

## Probe (measuring real 1C)

```
node dist/cli.js probe build                 # needs 1C:Enterprise installed (training edition works)
node dist/cli.js probe run                   # automatic checks in the thin client
node dist/cli.js probe run --manual          # plus click tests you perform
node dist/cli.js probe import build/probe/report-auto.json build/probe/report-manual.json
```

This writes measured profiles to `profiles/`. The default profile, `win-x86-8.3.27.1508-thin`, was produced this way. See [docs/probe.md](docs/probe.md).

## Using it from an agent

Setup for each client (Claude Code, Codex, Cursor, VS Code, Windsurf/Devin), the rule files for your 1C project and Windows notes: [docs/agents.md](docs/agents.md).

**MCP server.** `onec-html mcp` serves these tools on stdio:
- `get_rules`, `lint_html`
- `run_page`: inline screenshot, test data and size sweeps, performance timings
- `verify_page`: the same page and scenario in real 1C (measured)
- `preview_page`: opens a visible window for the user
- `list_profiles`, `show_profile` For Claude Code:

```
claude mcp add onec-html -- npx -y github:Jetvac/1C-HTML_Engine-AgentModule mcp
```

Other clients take the same command (`npx -y github:Jetvac/1C-HTML_Engine-AgentModule mcp`). For `run_page`, install WebKit once with `npx -y github:Jetvac/1C-HTML_Engine-AgentModule install-browser`. With the [portable build](#without-nodejs-portable-build), the command is the full path to `onec-html.exe` with the argument `mcp`, and WebKit is already included.

**Rules in your 1C project.** Paste [integrations/AGENTS-section.md](integrations/AGENTS-section.md) into the project's `AGENTS.md` (Codex, Cursor, Devin and others read it), or copy [integrations/cursor/1c-html.mdc](integrations/cursor/1c-html.mdc) to `.cursor/rules/`.

**Skill.** Copy [skills/1c-html/](skills/1c-html/) to `.claude/skills/` (Claude Code) or `.agents/skills/` (Codex) in your project. The skill tells the agent when and how to use the tools above.

**Without either.** Point the agent at [AGENTS.md](AGENTS.md) and let it run the CLI.

## Development

```
npm test             # node:test (WebKit tests skip if WebKit is not installed)
npm run validate     # catalog/profile schema and consistency
npm run typecheck
npm run docs:build   # regenerate docs/profiles/ and the status blocks after changing a profile
npm run docs:check   # CI: fails if generated docs are stale
npm run build:portable  # portable folder and archive for this OS (tools/build-portable.ts)
```
