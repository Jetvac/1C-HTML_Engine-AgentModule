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
| [PLAN.md](PLAN.md) | Roadmap |

Validate the data (Node 20+):

```
npm install
npm run validate
```
