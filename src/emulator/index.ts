// Emulator: loads a page in a real browser engine configured from a profile and reports what happened.
// Everything it reports is SIMULATED. Only a run inside real 1C is a measurement.
import { basename, dirname, resolve } from "node:path";
import type { Browser, ConsoleMessage, Route } from "playwright";
import type { Profile } from "../data.js";
import { Linter, type LintReport } from "../lint/index.js";
import { fillPlaceholders } from "../lint/placeholders.js";
import { MockHost } from "./host.js";
import { parseViewport, type Scenario } from "./scenario.js";
import { serveDirectory, type StaticServer } from "./server.js";
import { EVENTS_GLOBAL, planSimulation, type AppliedSimulation } from "./simulation.js";

export type LoadMode = "generated" | "template" | "url";

/**
 * Default field size. A profile's target.viewport is the size of the field in the form the probe ran in,
 * not a property of the platform, so it is recorded but not used. Test the widths your form really has.
 */
export const DEFAULT_VIEWPORT = { width: 641, height: 759 };

/** Simulation gaps that matter for layout get a warning instead of an info line. */
const LAYOUT_GAPS = new Set(["css.table.cellDisplayBlock", "css.table.fullBlockReflow", "css.layout.flexGap"]);
export type Engine = "webkit" | "chromium";

export interface RunOptions {
  profile: Profile;
  /** HTML source (generated/template modes). */
  html?: string;
  /** File the HTML came from; used for template-mode asset root and report names. */
  file?: string;
  /** URL for url mode. */
  url?: string;
  mode?: LoadMode;
  engine?: Engine;
  /** Disable the simulation layer (unmodified browser, same viewport). */
  raw?: boolean;
  /** Extra time after `load` for timers/rAF to settle, ms. Default 250. */
  settleMs?: number;
  /** Save a PNG of the field viewport here. */
  screenshot?: string;
  fullPage?: boolean;
  /** Allow requests to any host (default: only the page's own loopback/url origin). */
  allowNetwork?: boolean;
  /** Run the static linter on the HTML too (default true when html is given). */
  lint?: boolean;
  /** Mock 1C host behaviour, reactions and user steps. */
  scenario?: Scenario;
  /** Field size: "480x700", "480" or {width, height}. Default 641x759. */
  viewport?: string | { width: number; height?: number };
}

export interface RunIssue {
  id: string;
  severity: "error" | "warning" | "info";
  message: string;
}

export interface RunReport {
  tool: { name: "onec-html"; command: "run" };
  evidence: "simulated";
  profile: { id: string; title: string; provenance: string };
  browser: { engine: Engine; version: string; userAgent: string };
  load: { mode: LoadMode; file?: string; url: string };
  simulation: { enabled: boolean; applied: AppliedSimulation[]; notSimulated: string[] };
  document: {
    compatMode: string;
    doctype: string;
    title: string;
    viewport: { innerWidth: number; innerHeight: number; devicePixelRatio: number; source: string };
    scrollingElement: string | null;
    content: { scrollWidth: number; scrollHeight: number };
    horizontalOverflow: boolean;
    timing: { domContentLoadedMs: number | null; loadMs: number | null };
  };
  events: Record<string, unknown>[];
  console: { type: string; text: string; location?: string }[];
  pageErrors: { message: string; stack?: string }[];
  network: { blocked: string[]; failed: { url: string; error: string }[] };
  issues: RunIssue[];
  /** Mock 1C host: configuration, assumptions, click counts and the ordered trace. */
  host: Record<string, unknown> & { trace: unknown[] };
  lint?: Pick<LintReport, "summary"> & { findings: { featureId: string; severity: string; status: string }[] };
  screenshot?: string;
  summary: { errors: number; warnings: number; infos: number };
}

async function launch(engine: Engine): Promise<Browser> {
  const pw = await import("playwright");
  try {
    return await pw[engine].launch();
  } catch (err) {
    const msg = (err as Error).message;
    if (/Executable doesn't exist|browserType\.launch/i.test(msg) && /install/i.test(msg))
      throw new Error(`The ${engine} browser is not installed. Run: onec-html install-browser${engine === "webkit" ? "" : " " + engine} (installs the version this package's Playwright needs)`);
    throw err;
  }
}

export async function runPage(options: RunOptions): Promise<RunReport> {
  const { profile } = options;
  const mode: LoadMode = options.mode ?? (options.url ? "url" : "generated");
  const engine: Engine = options.engine ?? "webkit";
  const settleMs = options.settleMs ?? 250;
  if (mode !== "url" && options.html === undefined) throw new Error(`Mode ${mode} needs HTML input`);
  // Template placeholders ({{NAME}}) are filled with 0 so the page parses, as in the linter.
  const filled = options.html !== undefined ? fillPlaceholders(options.html) : undefined;
  const pageHtml = filled?.text;
  if (mode === "url" && !options.url) throw new Error("Mode url needs a URL");

  const viewport = options.viewport ? parseViewport(options.viewport, DEFAULT_VIEWPORT) : DEFAULT_VIEWPORT;
  const viewportSource = options.viewport ? "option" : "default (641x759; set it with --viewport)";
  const plan = options.raw ? { script: "", applied: [], notSimulated: [] } : planSimulation(profile);

  let server: StaticServer | undefined;
  const browser = await launch(engine);
  try {
    const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height }, deviceScaleFactor: 1 });
    if (plan.script) await context.addInitScript({ content: plan.script });

    // Allowed origin for network requests.
    let allowedOrigin: string | undefined;
    let templatePath: string | undefined;
    if (mode === "template") {
      const file = options.file && !options.file.startsWith("<") ? resolve(options.file) : resolve("page.html");
      templatePath = `/${basename(file)}`;
      server = await serveDirectory(dirname(file), { [templatePath]: pageHtml! });
      allowedOrigin = server.origin;
    } else if (mode === "url") {
      allowedOrigin = new URL(options.url!).origin;
    }

    const blocked: string[] = [];
    await context.route("**/*", (route: Route) => {
      const url = route.request().url();
      const local = url.startsWith("data:") || url.startsWith("about:") || url.startsWith("blob:");
      const own = allowedOrigin !== undefined && url.startsWith(allowedOrigin + "/");
      if (local || own || options.allowNetwork) return route.continue();
      blocked.push(url);
      return route.abort("blockedbyclient");
    });

    const page = await context.newPage();
    const consoleLog: RunReport["console"] = [];
    const pageErrors: RunReport["pageErrors"] = [];
    const failed: RunReport["network"]["failed"] = [];
    page.on("console", (m: ConsoleMessage) => {
      const loc = m.location();
      consoleLog.push({ type: m.type(), text: m.text(), ...(loc.url ? { location: `${loc.url}:${loc.lineNumber + 1}:${loc.columnNumber + 1}` } : {}) });
    });
    page.on("pageerror", (e: Error) => pageErrors.push({ message: e.message, ...(e.stack ? { stack: e.stack } : {}) }));
    page.on("requestfailed", (r) => {
      if (!blocked.includes(r.url())) failed.push({ url: r.url(), error: r.failure()?.errorText ?? "failed" });
    });

    const started = Date.now();
    let domContentLoadedMs: number | null = null;
    page.once("domcontentloaded", () => (domContentLoadedMs = Date.now() - started));
    const host = await MockHost.attach({ context, page, profile, scenario: options.scenario, mode, server, templatePath, url: options.url, started });
    // generated: data: URL (opaque origin, relative assets don't resolve, like a BSL-built string).
    // template: served from 127.0.0.1 so relative assets load. url: navigate to the URL.
    await host.load(pageHtml);
    await host.idle();
    const loadMs = Date.now() - started;
    if (options.scenario?.steps) await host.runSteps(options.scenario.steps);
    if (settleMs > 0) await page.waitForTimeout(settleMs);
    await host.idle();

    const doc = await page.evaluate((eventsGlobal) => {
      const d = document;
      const dt = d.doctype;
      const se = d.scrollingElement;
      const root = se ?? d.documentElement;
      return {
        compatMode: d.compatMode,
        doctype: dt ? `<!DOCTYPE ${dt.name}${dt.publicId ? ` PUBLIC "${dt.publicId}"` : ""}${dt.systemId ? ` "${dt.systemId}"` : ""}>` : "none",
        title: d.title,
        viewport: { innerWidth: window.innerWidth, innerHeight: window.innerHeight, devicePixelRatio: window.devicePixelRatio },
        scrollingElement: se ? se.tagName.toLowerCase() : null,
        content: { scrollWidth: root.scrollWidth, scrollHeight: root.scrollHeight },
        userAgent: navigator.userAgent,
        events: ((window as unknown as Record<string, unknown>)[eventsGlobal] as Record<string, unknown>[] | undefined) ?? [],
      };
    }, EVENTS_GLOBAL);

    let screenshot: string | undefined;
    if (options.screenshot) {
      screenshot = resolve(options.screenshot);
      await page.screenshot({ path: screenshot, fullPage: options.fullPage ?? false });
    }

    let lintReport: LintReport | undefined;
    // Lint whenever there is source: the run uses it to tell which unsimulated features the page uses.
    if (options.html !== undefined)
      lintReport = new Linter(profile).lint([{ file: options.file ?? "<stdin>", text: options.html, kind: "html" }]);
    const lint: RunReport["lint"] = !lintReport || options.lint === false ? undefined : {
      summary: lintReport.summary,
      findings: lintReport.findings.map((f) => ({ featureId: f.featureId, severity: f.severity, status: f.status })),
    };
    const used = new Set(lintReport?.findings.map((f) => f.featureId) ?? []);

    const horizontalOverflow = doc.content.scrollWidth > doc.viewport.innerWidth;
    const issues: RunIssue[] = [];
    for (const e of pageErrors) issues.push({ id: "run.pageError", severity: "error", message: `Uncaught error: ${e.message}` });
    for (const c of consoleLog) if (c.type === "error") issues.push({ id: "run.consoleError", severity: "warning", message: c.text });
    for (const url of blocked) issues.push({ id: "run.networkBlocked", severity: "warning", message: `Blocked request to ${url}. The field may not reach it either; inline the resource.` });
    for (const f of failed) issues.push({ id: "run.networkFailed", severity: "warning", message: `Request failed: ${f.url} (${f.error})` });
    if (horizontalOverflow)
      issues.push({ id: "run.horizontalOverflow", severity: "warning", message: `Content is ${doc.content.scrollWidth}px wide in a ${doc.viewport.innerWidth}px field viewport.` });
    const expectedMode = profile.target["compatMode"];
    if (typeof expectedMode === "string" && expectedMode !== "unknown" && doc.compatMode !== expectedMode)
      issues.push({
        id: "run.compatModeDiffers",
        severity: "info",
        message: `Page runs in ${doc.compatMode}; the profile's probe document ran in ${expectedMode}. Layout results from the profile may not carry over.`,
      });
    for (const e of doc.events)
      if (e.type === "throw-on-access")
        issues.push({ id: "run.simulatedThrow", severity: "info", message: `Page accessed ${String(e.name)} (${String(e.featureId)}); the simulation threw like the target does.` });
    issues.push(...host.issues);
    if (filled?.count) issues.push({ id: "run.templatePlaceholders", severity: "info", message: `${filled.count} template placeholder(s) (${filled.names.slice(0, 8).join(", ")}) were filled with 0 before loading.` });
    // Only for features the page uses (all of them when there is no source to lint, e.g. url mode).
    for (const id of plan.notSimulated) {
      if (lintReport && !used.has(id)) continue;
      const layout = LAYOUT_GAPS.has(id);
      issues.push({
        id: "run.notSimulated",
        severity: layout ? "warning" : "info",
        message: layout
          ? `The page uses ${id}, which does not work on the target, but this emulator renders it like a modern browser. Screenshots here will look right where 1C won't.`
          : `The page uses ${id}, which does not work on the target but is not simulated here; the emulator is more permissive.`,
      });
    }

    const all = [...issues.map((i) => i.severity), ...(lint ? [...Array(lint.summary.errors).fill("error"), ...Array(lint.summary.warnings).fill("warning")] : [])];
    return {
      tool: { name: "onec-html", command: "run" },
      evidence: "simulated",
      profile: { id: profile.id, title: profile.title, provenance: profile.provenance.kind },
      browser: { engine, version: browser.version(), userAgent: doc.userAgent },
      load: {
        mode,
        ...(options.file ? { file: options.file } : {}),
        url: mode === "generated" ? "data: URL (generated string, no base URL)" : mode === "template" ? `${allowedOrigin}${encodeURI(templatePath!)}` : options.url!,
      },
      simulation: { enabled: !options.raw, applied: plan.applied, notSimulated: plan.notSimulated },
      document: {
        compatMode: doc.compatMode,
        doctype: doc.doctype,
        title: doc.title,
        viewport: { ...doc.viewport, source: viewportSource },
        scrollingElement: doc.scrollingElement,
        content: doc.content,
        horizontalOverflow,
        timing: { domContentLoadedMs, loadMs },
      },
      events: doc.events,
      console: consoleLog,
      pageErrors,
      network: { blocked, failed },
      issues,
      host: { ...host.summary(), trace: host.trace },
      ...(lint ? { lint } : {}),
      ...(screenshot ? { screenshot } : {}),
      summary: {
        errors: all.filter((s) => s === "error").length,
        warnings: all.filter((s) => s === "warning").length,
        infos: issues.filter((i) => i.severity === "info").length,
      },
    };
  } finally {
    await browser.close();
    await server?.close();
  }
}
