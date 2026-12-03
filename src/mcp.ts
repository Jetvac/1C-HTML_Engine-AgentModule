// MCP server (stdio): the linter, the emulator and the profiles as tools, so an agent can call them
// without shelling out. Start with `onec-html mcp`. Nothing here may write to stdout except the transport.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import * as z from "zod";
import { cliCommand, DEFAULT_PROFILE, listProfiles, loadCatalog, loadProfile, packageRoot, statusOf } from "./data.js";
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

export const SERVER_INSTRUCTIONS =
  "Use these tools whenever HTML, CSS or JS will be shown in the 1C:Enterprise HTML Document Field " +
  "(Поле HTML-документа: an old embedded WebKit with a BSL bridge), including HTML built as strings in BSL " +
  "modules or kept in templates (макеты). Call get_rules before writing such a page, then lint_html every page " +
  "and fix every error. Key limits: no fetch, localStorage, sessionStorage, ?., ??, modules, flex gap, <dialog> " +
  "or type=date. A string without <html> is loaded as a URL, not shown.\n\n" +
  "run_page loads the page in an emulator with a mock 1C host (scenarios, test data, size sweeps, timings); its " +
  "results are SIMULATED. verify_page runs the same page and scenario in real 1C when it is installed (MEASURED). " +
  "preview_page opens a visible window for the user. " +
  "show_profile lists what works in each platform build.";

export function createServer(): McpServer {
  const server = new McpServer(
    { name: "onec-html", version: VERSION },
    {
      // Some clients (Codex) show only the start: the first 512 characters must stand alone.
      instructions: SERVER_INSTRUCTIONS,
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
        "The report's performance section has load, call (script + layout) and step times and main-thread stalls. " +
        "For load testing, give test data (data) and reference it in the scenario as {\"$json\": \"rows\", \"count\": \"$count\"}; sweep reruns per value and compares timings. " +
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
        data: z.record(z.string(), z.unknown()).optional().describe("Test data sources by name: a path to a .json file, a path to a .mjs module whose default export is (count) => data, or an inline array/object. Merged over the scenario's data."),
        vars: z.record(z.string(), z.unknown()).optional().describe('Values for "$name" references in the scenario, merged over its vars.'),
        sweep: z.object({ name: z.string(), values: z.array(z.union([z.number(), z.string()])).min(1) }).optional().describe('Rerun once per value of one var, e.g. {"name": "count", "values": [100, 1000, 10000]}, and compare timings. Returns a sweep report instead of a run report.'),
        slowMs: z.number().min(1).optional().describe("Calls and main-thread stalls at or above this are reported as slow. Default 300."),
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
        const data = args.data && Object.fromEntries(Object.entries(args.data).map(([k, v]) => [k, typeof v === "string" ? resolve(baseDir, v) : (v as Record<string, unknown>)]));
        const runOptions = { profile: loadProfile(args.profile), html: text, file, mode, raw: args.raw, settleMs: args.settleMs, scenario, viewport: args.viewport, data, vars: args.vars, slowMs: args.slowMs };
        if (args.sweep) {
          const { runSweep } = await import("./emulator/index.js");
          return json(await runSweep(runOptions, args.sweep));
        }
        const report = await runPage({ ...runOptions, screenshot: shot });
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
    "verify_page",
    {
      title: "Run a page in real 1C",
      description:
        "Runs the page in a real 1C:Enterprise HTML document field on this machine (MEASURED, not simulated): starts the thin client with a small processor, " +
        "plays the scenario (same format as run_page: BSL steps such as call/set*/replaceDocument run as real BSL; user steps such as click/fill are dispatched by page script, isTrusted false), " +
        "and returns errors, console, OnClick/ДокументСформирован events, call results with 1C value types, timings and a screenshot of the 1C window. " +
        "Use it to confirm what run_page found, before you call a page done. Needs 1C:Enterprise installed (Windows; the training edition works). Takes 10-30 s; a 1C window opens and closes.",
      inputSchema: {
        html: z.string().optional().describe("Page source text. Use this or path."),
        path: z.string().optional().describe("Path to an .html file."),
        profile: profileArg,
        scenario: z.record(z.string(), z.unknown()).optional().describe("Scenario object (docs/scenarios.md), as for run_page."),
        data: z.record(z.string(), z.unknown()).optional().describe("Test data sources by name, as for run_page."),
        vars: z.record(z.string(), z.unknown()).optional().describe('Values for "$name" references in the scenario.'),
        viewport: z.string().optional().describe('Field size to calibrate the 1C field to, e.g. "480x700". Default 641x759.'),
        screenshot: z.boolean().optional().describe("Return a PNG of the 1C window at the end. Default true."),
        platform: z.string().optional().describe("Path to 1cv8.exe or 1cv8t.exe. Default: the newest installed."),
        timeoutSec: z.number().min(10).max(900).optional().describe("Give up after this many seconds. Default 120."),
      },
    },
    async (args) => {
      let tmp: string | undefined;
      try {
        const { text, file } = source(args);
        const { verifyPage } = await import("./verify/index.js");
        const { normalizeScenario } = await import("./emulator/scenario.js");
        const baseDir = args.path ? dirname(resolve(args.path)) : process.cwd();
        const scenario = args.scenario ? normalizeScenario(args.scenario, baseDir) : undefined;
        const data = args.data && Object.fromEntries(Object.entries(args.data).map(([k, v]) => [k, typeof v === "string" ? resolve(baseDir, v) : (v as Record<string, unknown>)]));
        if (args.screenshot !== false) tmp = mkdtempSync(join(tmpdir(), "onec-html-"));
        const shot = tmp ? join(tmp, "1c.png") : undefined;
        const report = await verifyPage({
          html: text,
          file,
          profile: loadProfile(args.profile),
          scenario,
          data,
          vars: args.vars,
          viewport: args.viewport,
          screenshot: shot,
          platform: args.platform,
          timeoutMs: args.timeoutSec ? args.timeoutSec * 1000 : undefined,
        });
        const ok = shot && report.screenshots.some((s) => s.path === shot && s.outcome.startsWith("ok"));
        const extra: Content[] = ok ? [{ type: "image", data: readFileSync(shot).toString("base64"), mimeType: "image/png" }] : [];
        return json({ ...report, screenshots: report.screenshots.map((s) => (s.path === shot ? { ...s, path: "(attached)" } : s)) }, extra);
      } catch (e) {
        return fail((e as Error).message);
      } finally {
        if (tmp) rmSync(tmp, { recursive: true, force: true });
      }
    },
  );

  server.registerTool(
    "preview_page",
    {
      title: "Show a page to the user",
      description:
        "Opens the page in a visible WebKit window on the user's machine, with the same simulations and mock host as run_page, so the person can look at it and click. " +
        "Returns at once; the window stays open until the user closes it. Saving the file reloads it in the window. Host events go to the returned log file. " +
        "Use it when the user asks to see the page. Results are SIMULATED.",
      inputSchema: {
        path: z.string().describe("Path to the .html file (the window reloads when it changes)."),
        profile: profileArg,
        viewport: z.string().optional().describe('Field size, e.g. "480x700". Default 641x759.'),
        scenarioPath: z.string().optional().describe("Optional scenario file to play first (e.g. to render test data)."),
        data: z.record(z.string(), z.string()).optional().describe("Test data sources by name: paths to .json or .mjs files."),
        vars: z.record(z.string(), z.unknown()).optional().describe("Values for $name references."),
      },
    },
    async (args) => {
      try {
        const { spawn } = await import("node:child_process");
        const { openSync } = await import("node:fs");
        const cli = cliCommand();
        const argv = [...cli.args, "preview", resolve(args.path), "--format", "json"];
        if (args.profile) argv.push("--profile", args.profile);
        if (args.viewport) argv.push("--viewport", args.viewport);
        if (args.scenarioPath) argv.push("--scenario", resolve(args.scenarioPath));
        for (const [k, v] of Object.entries(args.data ?? {})) argv.push("--data", `${k}=${resolve(v)}`);
        for (const [k, v] of Object.entries(args.vars ?? {})) argv.push("--var", `${k}=${JSON.stringify(v)}`);
        const dir = mkdtempSync(join(tmpdir(), "onec-html-preview-"));
        const logFile = join(dir, "preview.log");
        const fd = openSync(logFile, "a");
        const child = spawn(cli.command, argv, { detached: true, stdio: ["ignore", fd, fd], cwd: packageRoot });
        child.unref();
        return json({ opened: true, pid: child.pid, log: logFile, note: "A WebKit window is opening. It reloads when the file is saved. Host events and the final report go to the log file." });
      } catch (e) {
        return fail((e as Error).message);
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
