# 1C-HTML_Engine-AgentModule

Constraints, and later a linter and an emulator, for HTML shown in the **1C:Enterprise HTML Document Field** (`Поле HTML-документа`), built so AI agents can follow them.

Give your agent a link to this repository. It should start with [AGENTS.md](AGENTS.md).

| Path | What |
| --- | --- |
| [AGENTS.md](AGENTS.md) | Rules and workflow for agents |
| [catalog/features.json](catalog/features.json) | Tracked features, detectors, fallbacks |
| [profiles/](profiles/) | Measured results per platform build / client |
| [docs/reference.md](docs/reference.md) | Engineering background and sources |
| [skills/1c-html/SKILL.md](skills/1c-html/SKILL.md) | Claude Code skill wrapper |
| [src/](src/) | `onec-html` CLI and linter |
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

## Development

```
npm test           # linter tests (node:test)
npm run validate   # catalog/profile schema and consistency
npm run typecheck
```
