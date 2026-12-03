// Emulator: loads a page in a real browser engine configured from a profile and reports what happened.
// Everything it reports is SIMULATED. Only a run inside real 1C is a measurement.
import { basename, dirname, resolve } from "node:path";
import type { Browser, ConsoleMessage, Route } from "playwright";
import type { Profile } from "../data.js";
import { Linter, type LintReport } from "../lint/index.js";
import { fillPlaceholders } from "../lint/placeholders.js";
import { watch } from "node:fs";
import { readFile } from "node:fs/promises";
import { describe as describeEntry } from "./format.js";
import { MockHost, type PerformanceData } from "./host.js";
import { parseViewport, type Scenario } from "./scenario.js";
import { serveDirectory, type StaticServer } from "./server.js";
import { TestData, type DataSource } from "./testdata.js";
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
  /** Calls and main-thread stalls at or above this are reported as slow. Default 300 ms. */
  slowMs?: number;
  /** Extra test-data sources (absolute paths or values), merged over the scenario's "data". */
  data?: Record<string, DataSource>;
  /** Values merged over the scenario's "vars". */
  vars?: Record<string, unknown>;
  /**
   * Live preview: open a visible browser window, log host events as they happen, reload the page when
   * the file changes, and finish when the window is closed (or on Ctrl+C).
   */
  preview?: {
    log: (line: string) => void;
    watch?: boolean;
    /** Ends the preview when it resolves (tests, tools). */
    until?: Promise<unknown>;
    /** Keep the window hidden (tests). */
    headless?: boolean;
    /** Listen for q + Enter on stdin to finish (default true). */
    stdin?: boolean;
  };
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
  /** Load, call and step timings and main-thread stalls (emulator timings, not 1C's). */
  performance: PerformanceData;
  lint?: Pick<LintReport, "summary"> & { findings: { featureId: string; severity: string; status: string }[] };
  screenshot?: string;
  summary: { errors: number; warnings: number; infos: number };
}

async function launch(engine: Engine, headed = false): Promise<Browser> {
  const pw = await import("playwright");
  try {
    return await pw[engine].launch({ headless: !headed });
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
  const browser = await launch(engine, !!options.preview && !options.preview.headless);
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
    const scenario = options.scenario || options.vars ? { ...options.scenario, vars: { ...options.scenario?.vars, ...options.vars } } : undefined;
    const sources = { ...options.scenario?.data, ...options.data };
    // Always present, so a $json reference without a matching source fails with a clear message.
    const data = await TestData.load(sources);
    const log = options.preview?.log;
    const LIVE = new Set(["replace-document", "DocumentComplete", "OnClick", "call", "set", "stall", "document-lost"]);
    const onEvent: Parameters<typeof MockHost.attach>[0]["onEvent"] = log
      ? (e) => (e.kind === "issue" ? log(`${e.issue.severity} ${e.issue.id}  ${e.issue.message}`) : LIVE.has(e.entry.type) && log(`g${e.entry.generation} ${describeEntry(e.entry)}`))
      : undefined;
    if (log) page.on("pageerror", (e: Error) => log(`error page script: ${e.message}`));
    const host = await MockHost.attach({ context, page, profile, scenario, mode, server, templatePath, url: options.url, started, slowMs: options.slowMs, data, onEvent });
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
    if (options.preview) await previewLoop(page, host, options, browser);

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
    for (const l of host.perf.loads)
      if ((l.domContentLoadedMs ?? 0) >= Math.max(1000, host.perf.slowMs))
        issues.push({ id: "run.slowLoad", severity: "warning", message: `Document generation ${l.generation} took ${l.domContentLoadedMs} ms to DOMContentLoaded in the emulator.` });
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
      performance: host.perf,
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

export interface SweepRun {
  value: unknown;
  summary: RunReport["summary"];
  issues: RunIssue[];
  pageErrors: number;
  /** Sum of script + layout time of all page-function calls, ms. */
  callsMs: number;
  slowestCall?: { name: string; ms: number };
  longestStallMs: number;
  domContentLoadedMs?: number;
  /** Wall time of all scenario steps, including simulated server delays, ms. */
  stepsMs: number;
  screenshot?: string;
}

export interface SweepReport {
  tool: { name: "onec-html"; command: "run --sweep" };
  evidence: "simulated";
  profile: RunReport["profile"];
  sweep: { name: string; values: unknown[] };
  runs: SweepRun[];
  scaling?: { metric: "callsMs"; perItemFirst: number; perItemLast: number; ratio: number; verdict: string };
  issues: RunIssue[];
  summary: RunReport["summary"];
}

/**
 * Run the same page and scenario once per value of one variable (usually a data size used as
 * {"$json": "rows", "count": "$count"}), and compare the timings. Screenshots get the value in their name.
 */
export async function runSweep(options: RunOptions, sweep: { name: string; values: unknown[] }): Promise<SweepReport> {
  if (!sweep.values.length) throw new Error("--sweep needs at least one value");
  const runs: SweepRun[] = [];
  for (const value of sweep.values) {
    const screenshot = options.screenshot?.replace(/(\.png)?$/i, `-${sweep.name}-${String(value)}.png`);
    const r = await runPage({ ...options, vars: { ...options.vars, [sweep.name]: value }, screenshot });
    const p = r.performance;
    const slowest = [...p.calls].sort((a, b) => b.scriptMs + b.layoutMs - (a.scriptMs + a.layoutMs))[0];
    runs.push({
      value,
      summary: r.summary,
      issues: r.issues.filter((i) => i.severity !== "info"),
      pageErrors: r.pageErrors.length,
      callsMs: Math.round(p.calls.reduce((s, c) => s + c.scriptMs + c.layoutMs, 0) * 10) / 10,
      ...(slowest ? { slowestCall: { name: slowest.name, ms: Math.round((slowest.scriptMs + slowest.layoutMs) * 10) / 10 } } : {}),
      longestStallMs: p.longestStallMs,
      domContentLoadedMs: p.loads[0]?.domContentLoadedMs,
      stepsMs: p.steps.reduce((s, x) => s + x.ms, 0),
      ...(r.screenshot ? { screenshot: r.screenshot } : {}),
    });
  }

  const issues: RunIssue[] = [];
  let scaling: SweepReport["scaling"];
  const numeric = runs.filter((r) => typeof r.value === "number" && (r.value as number) > 0);
  if (numeric.length >= 2) {
    const first = numeric[0]!, last = numeric[numeric.length - 1]!;
    if (first.callsMs >= 5 && (last.value as number) > (first.value as number)) {
      const perItemFirst = first.callsMs / (first.value as number);
      const perItemLast = last.callsMs / (last.value as number);
      const ratio = Math.round((perItemLast / perItemFirst) * 100) / 100;
      const verdict =
        ratio > 2 ? "superlinear: the cost per item grows with the data size" : ratio < 0.5 ? "sublinear (fixed costs dominate at small sizes)" : "roughly linear";
      scaling = { metric: "callsMs", perItemFirst: Math.round(perItemFirst * 1000) / 1000, perItemLast: Math.round(perItemLast * 1000) / 1000, ratio, verdict };
      if (ratio > 2)
        issues.push({
          id: "run.superlinear",
          severity: "warning",
          message: `Page-function time per item grew ${ratio}x from ${sweep.name}=${String(first.value)} to ${sweep.name}=${String(last.value)} (${first.callsMs} ms → ${last.callsMs} ms). Look for work that repeats per item (layout reads in a loop, innerHTML += in a loop, nested lookups).`,
        });
    }
  }
  const errors = runs.reduce((s, r) => s + r.summary.errors, 0);
  const warnings = runs.reduce((s, r) => s + r.summary.warnings, 0) + issues.length;
  return {
    tool: { name: "onec-html", command: "run --sweep" },
    evidence: "simulated",
    profile: { id: options.profile.id, title: options.profile.title, provenance: options.profile.provenance.kind },
    sweep,
    runs,
    ...(scaling ? { scaling } : {}),
    issues,
    summary: { errors, warnings, infos: 0 },
  };
}

export function formatSweepText(r: SweepReport): string {
  const out = [`Sweep (SIMULATED; emulator timings, not 1C's) — profile ${r.profile.id}, ${r.sweep.name} = ${r.sweep.values.join(", ")}`, ""];
  out.push(["value", "errors", "warnings", "calls ms", "slowest call", "max stall ms", "DOMContentLoaded ms", "steps ms"].join(" | "));
  for (const x of r.runs)
    out.push(
      [String(x.value), x.summary.errors, x.summary.warnings, x.callsMs, x.slowestCall ? `${x.slowestCall.name} ${x.slowestCall.ms}` : "-", x.longestStallMs, x.domContentLoadedMs ?? "-", x.stepsMs].join(" | "),
    );
  if (r.scaling) out.push("", `Scaling (calls ms per item): ${r.scaling.perItemFirst} → ${r.scaling.perItemLast}, x${r.scaling.ratio}: ${r.scaling.verdict}.`);
  for (const run of r.runs) for (const i of run.issues) out.push(`  [${String(run.value)}] ${i.severity} ${i.id}  ${i.message}`);
  for (const i of r.issues) out.push(`${i.severity} ${i.id}  ${i.message}`);
  return out.join("\n");
}

/** Keep the visible preview open: reload on file changes, end when the window closes or on Ctrl+C. */
async function previewLoop(page: import("playwright").Page, host: MockHost, options: RunOptions, browser: Browser): Promise<void> {
  const log = options.preview!.log;
  const file = options.file && !options.file.startsWith("<") ? resolve(options.file) : undefined;
  log(`Preview open (${options.profile.id}). Interact with the page; host events are listed here.`);
  log(file && options.preview!.watch !== false ? `Watching ${file}: saving it replaces the document, like a new render from 1C.` : "Not watching a file.");
  log("Close the window, press Ctrl+C, or type q and Enter to finish.");
  let timer: NodeJS.Timeout | undefined;
  let reloading = Promise.resolve();
  const watcher =
    file && options.preview!.watch !== false
      ? watch(file, () => {
          clearTimeout(timer);
          timer = setTimeout(() => {
            reloading = reloading.then(async () => {
              try {
                const text = await readFile(file, "utf8");
                const lint = new Linter(options.profile).lint([{ file, text, kind: "html" }]).summary;
                log(`File changed: lint ${lint.errors} error(s), ${lint.warnings} warning(s). Replacing the document.`);
                await host.load(fillPlaceholders(text).text);
                await host.idle();
              } catch (e) {
                log(`reload failed: ${(e as Error).message}`);
              }
            });
          }, 200);
        })
      : undefined;
  await new Promise<void>((done) => {
    page.once("close", () => done());
    browser.once("disconnected", () => done());
    process.once("SIGINT", () => done());
    options.preview!.until?.then(() => done(), () => done());
    // "q" + Enter on stdin also ends it (handy in terminals that don't pass Ctrl+C, and for scripts).
    if (options.preview!.stdin !== false && process.stdin.readable) {
      process.stdin.setEncoding("utf8");
      process.stdin.on("data", (chunk: string) => {
        if (/^\s*(q|quit|exit)\s*$/im.test(chunk)) done();
      });
      process.stdin.resume();
    }
  });
  if (options.preview!.stdin !== false) process.stdin.pause();
  watcher?.close();
  clearTimeout(timer);
  await reloading;
  log("Preview closed.");
}
