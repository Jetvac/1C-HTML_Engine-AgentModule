// onec-html verify: run a page in the real 1C HTML document field and report what happened.
//
// onec-html writes a job (the page with an instrumentation script first, the scenario converted to
// BSL-friendly steps, test data resolved), starts the 1C thin client with OnecHtmlVerify.epf, answers
// its screenshot requests, and turns result.json into a report shaped like "run"'s.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { packageRoot, type Profile } from "../data.js";
import { DEFAULT_VIEWPORT } from "../emulator/index.js";
import { parseViewport, stepKind, type Scenario, type Step } from "../emulator/scenario.js";
import { TestData, type DataSource } from "../emulator/testdata.js";
import { Linter } from "../lint/index.js";
import { findPlatform, thinClientFor } from "../probe/build.js";
import { scrubHref } from "../probe/import.js";
import { ensureVerifyEpf } from "./build.js";
import { captureWindow } from "./screenshot.js";

export interface VerifyOptions {
  html: string;
  file?: string;
  profile: Profile;
  scenario?: Scenario;
  data?: Record<string, DataSource>;
  vars?: Record<string, unknown>;
  /** Resolves data file paths. */
  baseDir?: string;
  /** Field size to calibrate to. Default 641x759 (same as run). */
  viewport?: string | { width: number; height: number };
  /** Final screenshot of the 1C window. */
  screenshot?: string;
  /** 1cv8.exe / 1cv8t.exe; default: newest installed. */
  platform?: string;
  timeoutMs?: number;
  settleMs?: number;
  rebuild?: boolean;
  /** Keep the job folder (job.json, result.json) for debugging. */
  keepJob?: boolean;
  log?: (line: string) => void;
}

export interface VerifyIssue {
  id: string;
  severity: "error" | "warning" | "info";
  message: string;
}

export interface VerifyReport {
  tool: { name: "onec-html"; command: "verify" };
  evidence: "measured";
  platform: { version: string; client: string; os: string; compatibilityMode: string; viewer: string; executable: string };
  profile: { id: string; title: string; provenance: string; note: string };
  load: { mode: "generated"; file?: string };
  document: Record<string, unknown> | null;
  events: Record<string, unknown>[];
  console: { type: string; text: string; generation: number }[];
  pageErrors: { message: string; source?: string; line?: number; generation: number }[];
  dialogs: Record<string, unknown>[];
  network: { failed: { url: string; tag: string; generation: number }[] };
  issues: VerifyIssue[];
  host: { trace: Record<string, unknown>[]; generations: number };
  performance: { loads: { generation: number; domContentLoadedMs: number | null; loadMs: number | null }[]; calls: { name: string; hostMs: number; generation: number }[] };
  lint: { summary: { errors: number; warnings: number; infos: number }; findings: { featureId: string; severity: string; status: string }[] };
  screenshots: { path: string; outcome: string }[];
  notes: string[];
  durationMs: number;
  summary: { errors: number; warnings: number; infos: number };
}

const CALL_NAME = /^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/;
const instrumentation = () => readFileSync(join(packageRoot, "probe", "verify", "instrument.js"), "utf8");

/** Put the instrumentation script first: after a doctype if there is one, otherwise before everything. */
export function instrument(html: string, script = instrumentation()): string {
  const tag = `<script>${script}</script>`;
  const m = /^(﻿?\s*(?:<!--[\s\S]*?-->\s*)*<!doctype[^>]*>)/i.exec(html);
  return m ? m[1] + tag + html.slice(m[1].length) : tag + html;
}

type JobStep = Record<string, unknown> & { kind: string };

/** JSON null → {"$null": true}: 1C's JSON reader turns null into Неопределено, which reaches JS as undefined. */
function encode(value: unknown): unknown {
  if (value === null) return { $null: true };
  if (Array.isArray(value)) return value.map(encode);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, encode(v)]));
  return value;
}

const label = (step: Step) => {
  const s = JSON.stringify(step);
  return s.length > 200 ? s.slice(0, 197) + "..." : s;
};

/** Scenario steps → steps the verify form understands. */
export async function convertSteps(steps: Step[] | undefined, ctx: { data: TestData; documents: Record<string, string>; script: string }): Promise<JobStep[]> {
  const out: JobStep[] = [];
  for (const raw of steps ?? []) {
    const step = (await ctx.data.resolve(raw)) as Step;
    const kind = stepKind(step);
    const s = step as Record<string, any>;
    const base = { label: label(raw), ...(step.as ? { as: step.as } : {}) };
    switch (kind) {
      case "call":
        if (!CALL_NAME.test(s.call)) throw new Error(`call "${s.call}": use a dotted name such as app.render`);
        out.push({ kind: "call", name: s.call, args: encode(s.args ?? []), ...base });
        break;
      case "getElementById":
        out.push({ kind, id: s.getElementById, ...base });
        break;
      case "setInnerHTML":
      case "setValue":
      case "setClassName":
      case "setStyleDisplay": {
        const property = { setInnerHTML: "innerHTML", setValue: "value", setClassName: "className", setStyleDisplay: "style.display" }[kind];
        const v = s[kind];
        out.push({ kind: "setProperty", id: v.id, property, value: encode(kind === "setInnerHTML" ? v.html : v.value), ...base });
        break;
      }
      case "replaceDocument": {
        const html = s.replaceDocument.file ? readFileSync(s.replaceDocument.file, "utf8") : String(s.replaceDocument.html ?? "");
        const key = `d${Object.keys(ctx.documents).length + 1}`;
        ctx.documents[key] = instrument(html, ctx.script);
        out.push({ kind, doc: key, ...base });
        break;
      }
      case "wait":
        out.push({ kind, ms: Number(s.wait), ...base });
        break;
      case "screenshot":
        out.push({ kind, path: resolve(s.screenshot), ...base });
        break;
      case "snapshot":
        out.push({ kind, name: s.snapshot, ...base });
        break;
      case "click":
      case "scriptClick":
      case "dispatchClick":
      case "focus":
        out.push({ kind: "page", action: kind, selector: s[kind], ...base });
        break;
      case "fill":
      case "type":
        out.push({ kind: "page", action: kind, selector: s.into, value: encode(s[kind]), ...base });
        break;
      case "scroll":
        out.push({ kind: "page", action: "scroll", selector: s.scroll, value: JSON.stringify({ top: s.top, left: s.left }), ...base });
        break;
      case "press":
      case "keyDown":
        out.push({ kind: "page", action: kind, selector: s.on ?? "", value: s[kind], ...base });
        break;
      case "keyUp":
        out.push({ kind: "page", action: kind, selector: "", value: s.keyUp, ...base });
        break;
      case "resize":
        out.push({ kind: "skip", reason: "the 1C field keeps the size set with --viewport", ...base });
        break;
    }
  }
  return out;
}

export interface VerifyJob {
  version: "1";
  viewport: { width: number; height: number };
  calibrationHtml: string;
  html: string;
  documents: Record<string, string>;
  handledActions: string[] | "*";
  captureAttributes: string[];
  vars: Record<string, unknown>;
  onDocumentComplete?: JobStep[];
  onClick: Record<string, JobStep[]>;
  steps: JobStep[];
  settleMs: number;
  documentTimeoutMs: number;
  finalShot: string;
}

export async function prepareJob(options: VerifyOptions): Promise<VerifyJob> {
  const scenario = options.scenario ?? {};
  const script = instrumentation();
  const data = await TestData.load({ ...(scenario.data ?? {}), ...(options.data ?? {}) }, options.baseDir);
  const documents: Record<string, string> = {};
  const ctx = { data, documents, script };
  const withDelay = async (r?: { delayMs?: number; steps: Step[] }) =>
    r ? [...(r.delayMs ? [{ kind: "wait", ms: r.delayMs, label: `delayMs ${r.delayMs}` }] : []), ...(await convertSteps(r.steps, ctx))] : undefined;
  const onClick: Record<string, JobStep[]> = {};
  for (const [action, r] of Object.entries(scenario.onClick ?? {})) onClick[action] = (await withDelay(r))!;
  const vars = Object.fromEntries(Object.entries({ ...(scenario.vars ?? {}), ...(options.vars ?? {}) }).map(([k, v]) => [`$${k}`, encode(v)]));
  return {
    version: "1",
    viewport: options.viewport ? parseViewport(options.viewport, DEFAULT_VIEWPORT) : { ...DEFAULT_VIEWPORT },
    calibrationHtml: "<html><body style=\"margin:0\"></body></html>",
    html: instrument(options.html, script),
    documents,
    handledActions: scenario.host?.handledActions ?? "*",
    captureAttributes: scenario.host?.captureAttributes ?? [],
    vars,
    onDocumentComplete: await withDelay(scenario.onDocumentComplete),
    onClick,
    steps: await convertSteps(scenario.steps, ctx),
    settleMs: options.settleMs ?? 1000,
    documentTimeoutMs: 15_000,
    finalShot: options.screenshot ? resolve(options.screenshot) : "",
  };
}

interface RawResult {
  kind: "onec-verify";
  host: Record<string, string>;
  trace: Record<string, unknown>[];
  pages: { generation: number; report: PageReport | null }[];
}

interface PageReport {
  document: Record<string, unknown> & { viewport?: { innerWidth: number; innerHeight: number }; horizontalOverflow?: boolean; content?: { scrollWidth: number }; timing?: { domContentLoadedMs: number | null; loadMs: number | null } };
  errors: { message: string; source?: string; line?: number }[];
  console: { type: string; text: string }[];
  resources: { tag: string; url: string }[];
  dialogs: Record<string, unknown>[];
  documentComplete: Record<string, unknown>[];
}

function killTree(pid: number | undefined): void {
  if (!pid) return;
  try {
    if (process.platform === "win32") spawn("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    else process.kill(pid, "SIGKILL");
  } catch {
    // already gone
  }
}

/** Start 1C, answer screenshot requests, wait for result.json. */
async function runJob(platform: string, epf: string, ib: string, dir: string, timeoutMs: number, log: (l: string) => void): Promise<{ raw: RawResult; shots: { path: string; outcome: string }[] }> {
  const client = thinClientFor(platform);
  const clientLog = join(dir, "client.log");
  const child = spawn(client, ["/F", ib, "/Execute", epf, "/C", `onechtml-verify=${dir}`, "/Out", clientLog, "/DisableStartupDialogs", "/DisableStartupMessages"], {
    stdio: "ignore",
    windowsHide: false,
  });
  let exited = false;
  child.on("exit", () => (exited = true));
  child.on("error", () => (exited = true));
  const shots: { path: string; outcome: string }[] = [];
  const answered = new Set<string>();
  const result = join(dir, "result.json");
  const deadline = Date.now() + timeoutMs;
  try {
    for (;;) {
      for (const name of readdirSync(dir).filter((n) => /^shot-\d+\.request$/.test(n) && !answered.has(n))) {
        answered.add(name);
        const target = readFileSync(join(dir, name), "utf8").replace(/^﻿/, "").trim();
        mkdirSync(dirname(target), { recursive: true });
        const outcome = captureWindow(child.pid!, target, dir);
        shots.push({ path: target, outcome });
        log(`screenshot ${target}: ${outcome}`);
        writeFileSync(join(dir, name.replace(".request", ".done")), outcome);
      }
      if (existsSync(result) && exited) break;
      if (exited) {
        // The client may exit a moment after writing the file.
        await new Promise((r) => setTimeout(r, 300));
        if (existsSync(result)) break;
        const messages = existsSync(clientLog) ? readFileSync(clientLog, "utf8").replace(/^﻿/, "").trim() : "";
        throw new Error(`1C exited without writing a result.${messages ? ` 1C reported:\n${messages}` : " Run again with --keep-job and check the job folder."}`);
      }
      if (Date.now() > deadline) throw new Error(`1C did not finish within ${Math.round(timeoutMs / 1000)} s (raise --timeout, or check for a dialog in the 1C window).`);
      await new Promise((r) => setTimeout(r, 200));
    }
  } finally {
    if (!exited) killTree(child.pid);
  }
  const raw = JSON.parse(readFileSync(result, "utf8").replace(/^﻿/, "")) as RawResult;
  return { raw, shots };
}

export async function verifyPage(options: VerifyOptions): Promise<VerifyReport> {
  const started = Date.now();
  const log = options.log ?? (() => {});
  if (process.platform !== "win32") throw new Error("verify runs the 1C:Enterprise thin client; it is supported on Windows only for now.");
  const platform = options.platform ?? findPlatform();
  if (!platform) throw new Error("1C:Enterprise not found. Install it (the training edition works) or pass --platform <path to 1cv8.exe or 1cv8t.exe>.");
  const { epf, ib, built } = ensureVerifyEpf(platform, { rebuild: options.rebuild });
  if (built) log(`Built ${epf}`);
  const job = await prepareJob(options);
  const dir = mkdtempSync(join(tmpdir(), "onec-html-verify-"));
  writeFileSync(join(dir, "job.json"), JSON.stringify(job));
  log(`1C is starting (${platform}); job ${dir}`);
  try {
    const { raw, shots } = await runJob(platform, epf, ib, dir, options.timeoutMs ?? 120_000, log);
    const injectedLines = instrumentation().split("\n").length - 1;
    return buildReport(raw, shots, {
      ...options,
      platformExe: platform,
      durationMs: Date.now() - started,
      viewport: job.viewport,
      injectedLines,
      documents: { main: job.html, ...job.documents },
    });
  } finally {
    if (!options.keepJob) rmSync(dir, { recursive: true, force: true });
    else log(`Job kept: ${dir}`);
  }
}

/** result.json → report. Exported for tests. */
export function buildReport(
  raw: RawResult,
  shots: { path: string; outcome: string }[],
  ctx: {
    html: string;
    file?: string;
    profile: Profile;
    platformExe: string;
    durationMs: number;
    viewport: { width: number; height: number };
    injectedLines?: number;
    /** The strings the field was given, by job key ("main", "d1", ...). */
    documents?: Record<string, string>;
  },
): VerifyReport {
  const issues: VerifyIssue[] = [];
  const add = (id: string, severity: VerifyIssue["severity"], message: string) => {
    if (!issues.some((i) => i.id === id && i.message === message)) issues.push({ id, severity, message });
  };
  // e1c:// hrefs carry the local infobase path.
  const trace = raw.trace.map((e) => (typeof e.href === "string" ? { ...e, href: scrubHref(e.href) } : e));
  // A load entry carries the generation it was assigned for; the generation of other entries is the
  // document that was in the field at the time (it changes when ДокументСформирован fires).
  const loads = trace.filter((e) => e.type === "load-document" && !e.skipped);
  // Measured: setting the field to the string it already holds doesn't reload anything (the form doesn't wait for it).
  for (const l of trace.filter((e) => e.type === "load-document" && e.skipped === "same-html"))
    add(
      "run.sameHtmlNoReload",
      "warning",
      `${l.doc === "main" ? "The page" : "A replaceDocument step"} set the field to the HTML string it already had (generation ${String(l.generation)}). 1C kept the current document (and its state) and didn't fire ДокументСформирован. Change the string (e.g. a version comment) when you need a fresh document.`,
    );
  const pages = raw.pages ?? [];
  const last = [...pages].reverse().find((p) => p.report)?.report ?? null;

  const pageErrors = pages.flatMap((p) => (p.report?.errors ?? []).map((e) => ({ ...e, generation: p.generation })));
  const consoleLog = pages.flatMap((p) => (p.report?.console ?? []).map((c) => ({ ...c, generation: p.generation })));
  const dialogs: Record<string, unknown>[] = pages.flatMap((p) => (p.report?.dialogs ?? []).map((d) => ({ ...d, generation: p.generation })));
  const failed = pages.flatMap((p) => (p.report?.resources ?? []).map((r) => ({ ...r, generation: p.generation })));

  // Line numbers count the injected script; take its lines off so they point into the page source.
  for (const e of pageErrors) if (typeof e.line === "number" && ctx.injectedLines && e.line > ctx.injectedLines) e.line -= ctx.injectedLines;
  for (const e of pageErrors) add("run.pageError", "error", `Uncaught error (g${e.generation}): ${e.message}${e.line ? ` (line ${e.line})` : ""}`);
  for (const c of consoleLog) if (c.type === "error") add("run.consoleError", "warning", `(g${c.generation}) ${c.text}`);
  for (const r of failed) add("run.networkFailed", "warning", `<${r.tag}> failed to load ${r.url || "(no url)"} (g${r.generation}). Inline the resource.`);
  for (const d of dialogs) add("verify.dialog", "info", `The page called ${String(d.type)}(${JSON.stringify(d.message)}); verify answered it without showing a dialog.`);

  const calib = trace.find((e) => e.type === "calibration");
  if (!calib || calib.ok !== true) add("verify.viewportNotSet", "info", `The field couldn't be sized to ${ctx.viewport.width}x${ctx.viewport.height}${calib?.message ? ` (${String(calib.message)})` : ""}; results are for the size in document.viewport.`);
  const vp = last?.document?.viewport;
  if (vp && calib?.ok === true && (Math.abs(vp.innerWidth - ctx.viewport.width) > 8 || Math.abs(vp.innerHeight - ctx.viewport.height) > 8))
    add("verify.viewportDiffers", "info", `Asked for a ${ctx.viewport.width}x${ctx.viewport.height} field, got ${vp.innerWidth}x${vp.innerHeight} (form units are coarse, or the 1C window is smaller).`);
  if (last?.document?.horizontalOverflow)
    add("run.horizontalOverflow", "warning", `Content is ${last.document.content?.scrollWidth}px wide in a ${vp?.innerWidth}px field.`);

  for (const e of trace) {
    switch (e.type) {
      case "document-lost":
        add("run.documentLost", "error", `The field navigated away from the generated document${e.href ? ` (to ${String(e.href)})` : ""}. An OnClick left with СтандартнаяОбработка = Истина does this; the page and its state are gone.`);
        break;
      case "OnClick":
        if (e.action && e.standardProcessing === true) add("run.unhandledAction", "warning", `OnClick got data-action="${String(e.action)}", but the scenario's host doesn't handle it (host.handledActions), so standard processing went ahead.`);
        break;
      case "call":
        if (e.outcome === "missing-function") add("run.callMissingFunction", "error", `Host called ${String(e.name)}(), but the page has no such function in generation ${e.generation}.`);
        else if (e.outcome === "page-exception") add("run.callException", "error", `Host call ${String(e.name)}() threw: ${String(e.message)}`);
        else if (e.outcome === "no-window") add("run.reactionFailed", "error", `Host call ${String(e.name)}(): Документ.defaultView was not available.`);
        else if (e.outcome === "ok" && e.primitive === false) add("run.callNonPrimitiveResult", "warning", `${String(e.name)}() returned ${String(e.resultType)} in 1C. Return a string or number (JSON for structures).`);
        break;
      case "host-dom":
        if (e.found === false) add("run.hostMissingNode", "warning", `Host looked up #${String(e.id)}, but it doesn't exist in generation ${e.generation}.`);
        else if (e.error) add("run.reactionFailed", "error", `Host write ${String(e.property)} of #${String(e.id)} failed: ${String(e.error)}`);
        break;
      case "step-error":
        add("run.reactionFailed", "error", `${String(e.source)}: step ${String(e.step)} failed in 1C: ${String(e.message)}`);
        break;
      case "page-action":
        if (e.outcome === "missing") add("verify.actionTargetMissing", "warning", `${String(e.action)}: nothing matches ${String(e.selector)}.`);
        else if (e.outcome !== "ok") add("verify.actionFailed", "warning", `${String(e.action)} ${String(e.selector)}: ${String(e.outcome)}`);
        break;
      case "step-skipped":
        add("verify.stepSkipped", "info", `${String(e.kind)} skipped: ${String(e.reason)}.`);
        break;
      case "document-complete-timeout":
        add("verify.noDocumentComplete", "error", `ДокументСформирован didn't fire within 15 s of loading generation ${e.generation}.`);
        break;
      case "before-replace":
        add(
          "run.callBeforeReplace",
          "warning",
          `${String(e.source)}: ${e.kind === "call" ? `call ${String(e.name)}` : `${String(e.kind)} ${String(e.name)}`} ran on the old document (generation ${e.generation}). The replacement assigned earlier in the same handler (generation ${String(e.pending)}) loads only after the handler returns. Do this in ДокументСформирован of the new document instead.`,
        );
        break;
      case "stale-reaction":
        add("run.staleReaction", "info", `${String(e.source)} came from generation ${String(e.fromGeneration)} and ran after the document was replaced.`);
        break;
      case "job-error":
      case "helper-error":
      case "report-error":
        add("verify.hostError", "warning", `${String(e.type)}: ${String(e.message)}`);
        break;
    }
  }
  // A generation that completed but has no page report: the instrumentation never ran.
  for (const p of pages) {
    if (p.report) continue;
    const completed = trace.some((e) => e.type === "DocumentComplete" && e.generation === p.generation);
    const lost = trace.some((e) => e.type === "document-lost" && e.generation === p.generation);
    if (!completed || lost) continue;
    const load = loads.find((l) => l.generation === p.generation);
    const html = load && ctx.documents ? ctx.documents[String(load.doc)] : undefined;
    if (html !== undefined && !/<html/i.test(html))
      add("verify.loadedAsUrl", "error", `Generation ${p.generation} has no <html> tag, so 1C treated the string as a URL and navigated to it instead of showing it. Wrap the content in <html>…</html> (a doctype or <body> alone is not enough).`);
    else add("verify.pageNotInstrumented", "warning", `Generation ${p.generation} loaded, but its page script never ran, so errors and console output from it are unknown.`);
  }
  for (const s of shots) if (!s.outcome.startsWith("ok")) add("verify.screenshotFailed", "warning", `Screenshot ${s.path}: ${s.outcome}`);

  const lintReport = new Linter(ctx.profile).lint([{ file: ctx.file ?? "<stdin>", text: ctx.html, kind: "html" }]);
  const lint = {
    summary: lintReport.summary,
    findings: lintReport.findings.map((f) => ({ featureId: f.featureId, severity: f.severity, status: f.status })),
  };

  const docComplete = pages.flatMap((p) => (p.report?.documentComplete ?? []).map((d) => ({ ...d })));
  const events = trace
    .filter((e) => ["load-document", "DocumentComplete", "OnClick", "document-lost"].includes(String(e.type)))
    .map((e) => {
      if (e.type !== "DocumentComplete") return e;
      const d = docComplete.find((x) => x.generation === e.generation);
      return d ? { ...e, afterDomContentLoaded: d.afterDomContentLoaded, loadAlreadyFired: d.loadAlreadyFired } : e;
    });
  const all = [...issues.map((i) => i.severity), ...Array(lint.summary.errors).fill("error"), ...Array(lint.summary.warnings).fill("warning")];
  const generations = Math.max(0, ...trace.map((e) => Number(e.generation) || 0));

  return {
    tool: { name: "onec-html", command: "verify" },
    evidence: "measured",
    platform: {
      version: raw.host.platform ?? "",
      client: raw.host.client ?? "",
      os: raw.host.osVersion ?? "",
      compatibilityMode: raw.host.compatibilityMode ?? "",
      viewer: raw.host.viewer ?? "",
      executable: ctx.platformExe,
    },
    profile: {
      id: ctx.profile.id,
      title: ctx.profile.title,
      provenance: ctx.profile.provenance.kind,
      note: "Used for the lint section only; the run itself is measured in the 1C client above.",
    },
    load: { mode: "generated", file: ctx.file },
    document: last?.document ? { ...last.document, viewport: { ...last.document.viewport, source: `1C field, calibrated to ${ctx.viewport.width}x${ctx.viewport.height}` } } : null,
    events,
    console: consoleLog,
    pageErrors,
    dialogs,
    network: { failed },
    issues,
    host: { trace, generations },
    performance: {
      loads: pages.map((p) => ({ generation: p.generation, domContentLoadedMs: p.report?.document?.timing?.domContentLoadedMs ?? null, loadMs: p.report?.document?.timing?.loadMs ?? null })),
      calls: trace.filter((e) => e.type === "call" && typeof e.hostMs === "number").map((e) => ({ name: String(e.name), hostMs: Number(e.hostMs), generation: Number(e.generation) })),
    },
    lint,
    screenshots: shots,
    notes: [
      "Measured in the 1C client: the page ran in a real HTML document field.",
      "onec-html added one script before the page's own (error, console and timing capture; alert/confirm/prompt don't block).",
      "User steps (click, fill, press, ...) are dispatched by page script: events have isTrusted = false, and keys have no default action. Host steps (call, set*, replaceDocument) are real BSL calls.",
    ],
    durationMs: ctx.durationMs,
    summary: {
      errors: all.filter((s) => s === "error").length,
      warnings: all.filter((s) => s === "warning").length,
      infos: issues.filter((i) => i.severity === "info").length,
    },
  };
}

export function formatVerifyText(r: VerifyReport, options: { color?: boolean } = {}): string {
  const paint = (code: number) => (s: string) => (options.color ? `\x1b[${code}m${s}\x1b[0m` : s);
  const red = paint(31), yellow = paint(33), dim = paint(2), bold = paint(1);
  const sev = (s: string) => (s === "error" ? red("error  ") : s === "warning" ? yellow("warning") : dim("info   "));
  const out: string[] = [];
  const p = r.platform;
  out.push(bold(`Verify (MEASURED in 1C) — ${p.version} ${p.client} client`) + (p.viewer ? dim(` (${p.viewer})`) : ""));
  const d = r.document as { compatMode?: string; doctype?: string; viewport?: { innerWidth: number; innerHeight: number }; content?: { scrollWidth: number; scrollHeight: number } } | null;
  out.push(d ? `Document: ${d.compatMode}, doctype ${d.doctype}, field ${d.viewport?.innerWidth}x${d.viewport?.innerHeight}, content ${d.content?.scrollWidth}x${d.content?.scrollHeight}` : "Document: no report (the page was lost or the helper didn't run)");
  out.push("");
  for (const i of r.issues) out.push(`${sev(i.severity)} ${i.id}  ${i.message}`);
  const l = r.lint.summary;
  out.push(`Lint (${r.profile.id}): ${l.errors} error(s), ${l.warnings} warning(s), ${l.infos} info.`);
  out.push("", `Host (real 1C): ${r.host.generations} document generation(s).`);
  for (const e of r.host.trace.filter((e) => ["load-document", "DocumentComplete", "OnClick", "call", "host-dom", "page-action", "document-lost", "reaction-start", "screenshot"].includes(String(e.type)))) {
    out.push(`  ${dim(`${String(e.t).padStart(5)}ms g${e.generation}`)} ${describeVerify(e)}`);
  }
  const loads = r.performance.loads.map((x) => `g${x.generation} DOMContentLoaded ${x.domContentLoadedMs ?? "?"} ms, load ${x.loadMs ?? "?"} ms`).join("; ");
  out.push("", `Timings (1C): ${loads || "none"}`);
  if (r.console.length) {
    out.push("", "Console:");
    for (const c of r.console) out.push(`  [${c.type}] ${c.text}`);
  }
  for (const s of r.screenshots) out.push("", `Screenshot: ${s.path} (${s.outcome})`);
  out.push("", `${r.summary.errors} error(s), ${r.summary.warnings} warning(s), ${r.summary.infos} info. Measured in ${p.version} in ${Math.round(r.durationMs / 1000)} s.`);
  return out.join("\n");
}

function describeVerify(e: Record<string, unknown>): string {
  switch (e.type) {
    case "OnClick":
      return `OnClick action=${e.action ?? "-"} href=${e.href ?? "-"} СтандартнаяОбработка=${e.standardProcessing ? "Истина" : "Ложь"}${e.eventIsTrusted === "false" ? " (scripted)" : ""}`;
    case "call": {
      const args = JSON.stringify(e.args ?? []);
      return `call ${e.name}(${args.length > 120 ? args.slice(0, 117) + "..." : args}) -> ${e.outcome}${e.outcome === "ok" ? ` ${String(e.resultType)} ${JSON.stringify(e.value)}` : e.message ? `: ${e.message}` : ""} (${e.hostMs ?? "?"} ms)`;
    }
    case "host-dom":
      return e.property ? `set #${e.id}.${e.property} -> ${e.found ? (e.error ? `error: ${e.error}` : `read back ${JSON.stringify(e.readBack)}`) : "missing"}` : `getElementById(${e.id}) -> ${e.found ? "found" : "missing"}`;
    case "page-action":
      return `${e.action} ${e.selector} -> ${e.outcome}`;
    case "reaction-start":
      return `reaction ${e.label}`;
    case "load-document":
      return e.skipped === "same-html" ? `set the same HTML again (${e.chars} chars): no reload` : `load document g${e.generation} (${e.chars} chars)`;
    case "before-replace":
      return `${e.kind} ${e.name} reached the old document (g${e.pending} loads after the handler)`;
    case "document-lost":
      return `document lost (field navigated to ${e.href})`;
    case "screenshot":
      return `screenshot ${e.outcome}`;
    default:
      return String(e.type);
  }
}
