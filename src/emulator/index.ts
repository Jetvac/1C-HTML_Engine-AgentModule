// Emulator: loads a page in a real browser engine configured from a profile and reports what happened.
// Everything it reports is SIMULATED. Only a run inside real 1C is a measurement.
import { basename, dirname, resolve } from "node:path";
import type { Browser, ConsoleMessage, Route } from "playwright";
import type { Profile } from "../data.js";
import { Linter, type LintReport } from "../lint/index.js";
import { serveDirectory, type StaticServer } from "./server.js";
import { EVENTS_GLOBAL, planSimulation, type AppliedSimulation } from "./simulation.js";

export type LoadMode = "generated" | "template" | "url";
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
    viewport: { innerWidth: number; innerHeight: number; devicePixelRatio: number };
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
      throw new Error(`The ${engine} browser is not installed. Run: npx playwright install ${engine}`);
    throw err;
  }
}

export async function runPage(options: RunOptions): Promise<RunReport> {
  const { profile } = options;
  const mode: LoadMode = options.mode ?? (options.url ? "url" : "generated");
  const engine: Engine = options.engine ?? "webkit";
  const settleMs = options.settleMs ?? 250;
  if (mode !== "url" && options.html === undefined) throw new Error(`Mode ${mode} needs HTML input`);
  if (mode === "url" && !options.url) throw new Error("Mode url needs a URL");

  const viewport = profile.target.viewport ?? { width: 641, height: 759 };
  const plan = options.raw ? { script: "", applied: [], notSimulated: [] } : planSimulation(profile);

  let server: StaticServer | undefined;
  const browser = await launch(engine);
  try {
    const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height }, deviceScaleFactor: 1 });
    if (plan.script) await context.addInitScript({ content: plan.script });

    // Load target and allowed origin.
    let target = "about:blank";
    let allowedOrigin: string | undefined;
    if (mode === "template") {
      const file = options.file && !options.file.startsWith("<") ? resolve(options.file) : resolve("page.html");
      const name = basename(file);
      server = await serveDirectory(dirname(file), { [`/${name}`]: options.html! });
      target = `${server.origin}/${encodeURIComponent(name)}`;
      allowedOrigin = server.origin;
    } else if (mode === "url") {
      target = options.url!;
      allowedOrigin = new URL(target).origin;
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
    if (mode === "generated") {
      // Same as Playwright's setContent (document.write into about:blank): no base URL, so relative
      // asset URLs don't resolve. That mirrors a generated HTML string. Use template mode for assets.
      await page.setContent(options.html!, { waitUntil: "load" });
    } else {
      await page.goto(target, { waitUntil: "load" });
    }
    const loadMs = Date.now() - started;
    if (settleMs > 0) await page.waitForTimeout(settleMs);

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
    for (const id of plan.notSimulated)
      issues.push({ id: "run.notSimulated", severity: "info", message: `${id} is not working on the target but is not simulated here; the emulator is more permissive.` });

    let lint: RunReport["lint"];
    if (options.html !== undefined && options.lint !== false) {
      const report = new Linter(profile).lint([{ file: options.file ?? "<stdin>", text: options.html, kind: "html" }]);
      lint = { summary: report.summary, findings: report.findings.map((f) => ({ featureId: f.featureId, severity: f.severity, status: f.status })) };
    }

    const all = [...issues.map((i) => i.severity), ...(lint ? [...Array(lint.summary.errors).fill("error"), ...Array(lint.summary.warnings).fill("warning")] : [])];
    return {
      tool: { name: "onec-html", command: "run" },
      evidence: "simulated",
      profile: { id: profile.id, title: profile.title, provenance: profile.provenance.kind },
      browser: { engine, version: browser.version(), userAgent: doc.userAgent },
      load: { mode, ...(options.file ? { file: options.file } : {}), url: mode === "generated" ? "about:blank (setContent)" : target },
      simulation: { enabled: !options.raw, applied: plan.applied, notSimulated: plan.notSimulated },
      document: {
        compatMode: doc.compatMode,
        doctype: doc.doctype,
        title: doc.title,
        viewport: doc.viewport,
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
