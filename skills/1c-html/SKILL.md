---
name: 1c-html
description: Use when writing, reviewing or debugging HTML/CSS/JS shown in a 1C:Enterprise HTML Document Field (Поле HTML-документа), or BSL code that talks to it (Документ, ПриНажатии, ДокументСформирован). Gives the engine's measured constraints per platform build and the bridge conventions.
---

# 1C HTML Document Field

1. Read `AGENTS.md` from the 1C-HTML_Engine-AgentModule repository (https://github.com/Jetvac/1C-HTML_Engine-AgentModule). Follow it as the rule set.
2. Pick the target profile from `profiles/` (default: `win-x64-8.3.25.1286-baseline`). Treat `not-tested` features as unsupported.
3. Check every feature the page uses against `catalog/features.json` and the profile. Apply each `fallback` where the status isn't `pass`.
4. In your report, list the untested features you relied on. Mark browser/emulator results as simulated, not measured.
