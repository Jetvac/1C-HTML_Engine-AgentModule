// MCP server (stdio): the linter, the emulator and the profiles as tools, so an agent can call them
// without shelling out. Start with `onec-html mcp`. Nothing here may write to stdout except the transport.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import * as z from "zod";
import { DEFAULT_PROFILE, listProfiles, loadCatalog, loadProfile, packageRoot, statusOf } from "./data.js";
import { Linter, kindOf, type LintInput } from "./lint/index.js";

const VERSION = (JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8")) as { version: string }).version;

type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
const json = (value: unknown, extra: Content[] = []) => ({ content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }, ...extra] });
const fail = (message: string) => ({ content: [{ type: "text" as const, text: message }], isError: true });

const profileArg = z
  .string()
  .optional()
  .describe(`Profile ID (see list_profiles) or path to a profile .json. Default: ${DEFAULT_PROFILE}.`);

/** HTML from either inline text or a file path. */
function source(args: { html?: string; path?: string }): { text: string; file: string } {
  if (args.html !== undefined && args.path !== undefined) throw new Error("Pass either html or path, not both.");
  if (args.path !== undefined) return { text: readFileSync(args.path, "utf8"), file: resolve(args.path) };
  if (args.html !== undefined) return { text: args.html, file: "<inline>" };
  throw new Error("Pass html (the page text) or path (a file).");
}

export function createServer(): McpServer {
  const server = new McpServer(
    { name: "onec-html", version: VERSION },
    {
      instructions:
        "Tools for HTML that runs inside the 1C:Enterprise HTML Document Field (an old embedded WebKit with a BSL bridge). " +
        "Call get_rules once before writing a page. Then lint_html every page you write, and fix every error. " +
        "Use run_page to load the page in an emulator. run_page results are SIMULATED; only a run in real 1C is measured.",
    },
  );

  server.registerTool(
    "get_rules",
    {
      title: "Rules for the 1C HTML Document Field",
      description: "Returns AGENTS.md: what the field supports, the bridge conventions (ПриНажатии, calling page functions), and the workflow.",
      inputSchema: {},
    },
    async () => ({ content: [{ type: "text" as const, text: readFileSync(join(packageRoot, "AGENTS.md"), "utf8") }] }),
  );

  server.registerTool(
    "lint_html",
    {
      title: "Lint a page",
      description:
        "Static check of HTML (with inline CSS/JS), or a CSS/JS file, against a profile. Returns findings with severity " +
        "(error = does not work on the target, warning = untested or degraded, info = guarded or documented), " +
        "locations, and the recommended fallback. {{PLACEHOLDERS}} are read as 0.",
      inputSchema: {
        html: z.string().optional().describe("Page source text. Use this or path."),
        path: z.string().optional().describe("Path to an .html/.css/.js file. Linked local <script src>/<link> files are not followed for inline html."),
        kind: z.enum(["html", "css", "js"]).optional().describe("Overrides detection by file extension."),
        profile: profileArg,
      },
    },
    async (args) => {
      try {
        const { text, file } = source(args);
        const input: LintInput = { file, text, kind: args.kind ?? (args.path ? kindOf(args.path) : "html") };
        return json(new Linter(loadProfile(args.profile)).lint([input]));
      } catch (e) {
        return fail((e as Error).message);
      }
    },
  );

  server.registerTool(
    "run_page",
    {
      title: "Run a page in the emulator",
      description:
        "Loads the page in Playwright WebKit in a 641x759 field (see viewport) with the profile's simulations (storage throws, date inputs become text, missing APIs removed) " +
        "and a mock 1C host. Returns document mode, page errors, console, blocked requests, overflow, the host trace and the lint summary. " +
        "Pass a scenario to click, type, call page functions and replace the document like BSL would (format: docs/scenarios.md). " +
        "Results are SIMULATED. Needs `onec-html install-browser` once.",
      inputSchema: {
        html: z.string().optional().describe("Page source text. Use this or path."),
        path: z.string().optional().describe("Path to an .html file."),
        profile: profileArg,
        mode: z.enum(["generated", "template"]).optional().describe("generated (default): like an HTML string from BSL, no base URL. template: serve the file's folder so relative assets load (needs path)."),
        raw: z.boolean().optional().describe("Turn the simulations off, to compare."),
        scenario: z.record(z.string(), z.unknown()).optional().describe("Scenario object: { host?, vars?, onDocumentComplete?, onClick?, steps? } (docs/scenarios.md). Relative file paths in it (replaceDocument.file, screenshot) resolve against the page's folder, or the working directory for inline html."),
        screenshot: z.boolean().optional().describe("Return a PNG of the field viewport."),
        settleMs: z.number().min(0).max(10_000).optional().describe("Extra time after load for timers to settle. Default 250."),
        viewport: z.string().optional().describe('Field size, e.g. "480x700" or "480". Default 641x759. A scenario can also change it mid-run with {"resize": "480x700"}.'),
      },
    },
    async (args) => {
      let tmp: string | undefined;
      try {
        const { text, file } = source(args);
        const mode = args.mode ?? "generated";
        if (mode === "template" && !args.path) throw new Error("mode template needs path.");
        const { runPage } = await import("./emulator/index.js");
        const { normalizeScenario } = await import("./emulator/scenario.js");
        const baseDir = args.path ? dirname(resolve(args.path)) : process.cwd();
        const scenario = args.scenario ? normalizeScenario(args.scenario, baseDir) : undefined;
        if (args.screenshot) tmp = mkdtempSync(join(tmpdir(), "onec-html-"));
        const shot = tmp ? join(tmp, "page.png") : undefined;
        const report = await runPage({ profile: loadProfile(args.profile), html: text, file, mode, raw: args.raw, settleMs: args.settleMs, screenshot: shot, scenario, viewport: args.viewport });
        const extra: Content[] = shot ? [{ type: "image", data: readFileSync(shot).toString("base64"), mimeType: "image/png" }] : [];
        return json({ ...report, screenshot: shot ? "(attached)" : undefined }, extra);
      } catch (e) {
        return fail((e as Error).message);
      } finally {
        if (tmp) rmSync(tmp, { recursive: true, force: true });
      }
    },
  );

  server.registerTool(
    "list_profiles",
    {
      title: "List target profiles",
      description: "Measured or transcribed targets (platform build, client, doctype mode). One is the default.",
      inputSchema: {},
    },
    async () => json(listProfiles().map((p) => ({ id: p.id, title: p.title, provenance: p.provenance.kind, default: p.id === DEFAULT_PROFILE }))),
  );

  server.registerTool(
    "show_profile",
    {
      title: "Show a profile",
      description: "Target, host behaviour and per-feature status (pass, fail, degraded, not-tested, blocked-by-host) with evidence and fallback.",
      inputSchema: {
        profile: profileArg,
        status: z.array(z.enum(["pass", "fail", "degraded", "not-tested", "blocked-by-host"])).optional().describe("Only features with these statuses."),
        feature: z.string().optional().describe("Only features whose ID starts with this, e.g. css.table or bridge."),
      },
    },
    async (args) => {
      try {
        const profile = loadProfile(args.profile);
        const features = loadCatalog()
          .features.filter((f) => !args.feature || f.id.startsWith(args.feature))
          .map((f) => ({ id: f.id, title: f.title, documented: f.documented, ...statusOf(profile, f.id), fallback: f.fallback }))
          .filter((f) => !args.status || args.status.includes(f.status));
        return json({ id: profile.id, title: profile.title, target: profile.target, provenance: profile.provenance, host: profile.host, features });
      } catch (e) {
        return fail((e as Error).message);
      }
    },
  );

  return server;
}

export async function serveMcp(): Promise<void> {
  const server = createServer();
  await server.connect(new StdioServerTransport());
}
