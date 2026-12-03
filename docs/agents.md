# Setting up an agent

The agent that writes HTML for 1C works in your 1C project, not in this repository. It needs two things there:

1. **The tools.** The `onec-html` MCP server, or the CLI if your agent can't use MCP.
2. **A reason to use them.** The MCP server tells clients when to use it (server instructions), but not every client passes that to the model. Add one of the rule files below so the agent knows the field is not a modern browser before it writes anything.

Below, `<server>` is one of these:

| Install | command | args |
| --- | --- | --- |
| npx (needs Node.js 20+) | `npx` | `["-y", "github:Jetvac/1C-HTML_Engine-AgentModule", "mcp"]` |
| Portable build (no Node.js) | full path to `onec-html.exe` | `["mcp"]` |

With npx, run `npx -y github:Jetvac/1C-HTML_Engine-AgentModule install-browser` once so `run_page` has WebKit. The portable build already has it. The first npx start downloads the package and can take a minute; later starts use the npm cache.

## Rule files

| File | Use it for |
| --- | --- |
| [integrations/AGENTS-section.md](../integrations/AGENTS-section.md) | Paste into the `AGENTS.md` of your 1C project. Codex, Cursor, Devin/Windsurf and others read `AGENTS.md`. |
| [integrations/cursor/1c-html.mdc](../integrations/cursor/1c-html.mdc) | Cursor: copy to `.cursor/rules/1c-html.mdc`. It is attached when `*.html`, `*.htm` or `*.bsl` files are in context. |
| [skills/1c-html/](../skills/1c-html/SKILL.md) | Skill (Claude Code, Codex): the workflow, loaded when the task matches. |

The section and the Cursor rule hold the same text: the hard limits, the bridge rules and the checks. The full rules are in [AGENTS.md](../AGENTS.md), and the `get_rules` tool returns them.

## Claude Code

```
claude mcp add onec-html -- npx -y github:Jetvac/1C-HTML_Engine-AgentModule mcp
```

Skill: copy `skills/1c-html/` to `.claude/skills/1c-html/` in the project, or to `~/.claude/skills/1c-html/`.

## Codex

```
codex mcp add onec-html -- npx -y github:Jetvac/1C-HTML_Engine-AgentModule mcp
```

Or in `~/.codex/config.toml` (or `.codex/config.toml` in a trusted project):

```toml
[mcp_servers.onec-html]
command = "npx"
args = ["-y", "github:Jetvac/1C-HTML_Engine-AgentModule", "mcp"]
startup_timeout_sec = 120   # the default is 10 s; the first npx start takes longer
tool_timeout_sec = 300      # run_page with a sweep can take minutes
```

Codex shows the server instructions to the model. Rules: add the section to the project's `AGENTS.md`. Skill: copy `skills/1c-html/` to `.agents/skills/1c-html/` in the repository, or to `~/.agents/skills/1c-html/`.

## Cursor

`.cursor/mcp.json` in the project, or `~/.cursor/mcp.json` for all projects:

```json
{
  "mcpServers": {
    "onec-html": {
      "command": "npx",
      "args": ["-y", "github:Jetvac/1C-HTML_Engine-AgentModule", "mcp"]
    }
  }
}
```

Rules: copy `integrations/cursor/1c-html.mdc` to `.cursor/rules/`. A plain `.md` file there is ignored. Cursor also reads `AGENTS.md`, so the section works too. Cursor shows images that tools return, so `run_page` screenshots reach the model if it supports images.

## VS Code (GitHub Copilot)

`.vscode/mcp.json` (note `servers` and `type`):

```json
{
  "servers": {
    "onec-html": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "github:Jetvac/1C-HTML_Engine-AgentModule", "mcp"]
    }
  }
}
```

The VS Code docs now mark this format as deprecated for Copilot. The new format is `.mcp.json` in the workspace root, with the same entry under `mcpServers`. Rules: paste the section into `.github/copilot-instructions.md`.

## Windsurf / Devin

The Windsurf docs now point to Devin. Use `.devin/mcp_config.json` in the project, or `~/.config/devin/mcp_config.json` (on Windows `%APPDATA%\devin\mcp_config.json`):

```json
{
  "mcpServers": {
    "onec-html": {
      "command": "npx",
      "args": ["-y", "github:Jetvac/1C-HTML_Engine-AgentModule", "mcp"]
    }
  }
}
```

Or run `devin mcp add onec-html -- npx -y github:Jetvac/1C-HTML_Engine-AgentModule mcp`. Rules: the root `AGENTS.md` is always on, so add the section there.

## Other clients

Any MCP client that starts stdio servers works: give it `<server>`. Without MCP, have the agent run the CLI. Use `npx -y github:Jetvac/1C-HTML_Engine-AgentModule lint page.html`, or `onec-html.exe lint page.html` from the portable build, and point it at the section or AGENTS.md.

## Windows

- **npx doesn't start.** Some clients start the command without a shell and can't find `npx` (it's `npx.cmd`). Use `"command": "cmd", "args": ["/c", "npx", "-y", "github:Jetvac/1C-HTML_Engine-AgentModule", "mcp"]`, or use the portable build.
- **Portable build.** In JSON, escape the backslashes in the path:

```json
{ "mcpServers": { "onec-html": { "command": "C:\\Tools\\onec-html-win-x64\\onec-html.exe", "args": ["mcp"] } } }
```

## Checking the setup

Ask the agent: "Lint `<p>ok</p>` with onec-html." It should call `lint_html` and report 0 errors. If it doesn't know the tool, the server didn't start: see the client's MCP log.
