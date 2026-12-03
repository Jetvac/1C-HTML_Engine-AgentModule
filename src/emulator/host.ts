// Mock 1C host: stands in for the managed form around the HTML Document Field.
// It models the measured/documented surface (DOM access from BSL, OnClick with the data-action anchor
// convention, DocumentComplete, document replacement) and records a trace. Ordering and delivery rules
// that 1C hasn't measured come from HostConfig and are reported as assumptions.
import { readFileSync } from "node:fs";
import type { BrowserContext, Page } from "playwright";
import { statusOf, type Profile } from "../data.js";
import { DEFAULT_HOST_CONFIG, parseViewport, stepKind, type HostConfig, type Reaction, type Scenario, type Step } from "./scenario.js";
import type { StaticServer } from "./server.js";
import type { TestData } from "./testdata.js";

export type ClickKind = "pointer" | "keyboard" | "script";

export interface ClickData {
  kind: ClickKind;
  nested: boolean;
  delivered: boolean;
  handled: boolean;
  action: string | null;
  payload: string | null;
  href: string | null;
  anchor: { id: string | null; className: string; text: string } | null;
  element: { tag: string; id: string | null };
  /** host.captureAttributes read at click time. */
  attributes: Record<string, string | null> | null;
  docId: string;
  seq: number;
  /** A page listener called preventDefault() (only reported for clicks the host didn't cancel itself). */
  defaultPreventedByPage: boolean;
}

interface StallMessage {
  stall: number;
  docId: string;
}

/** Timings collected during a run. All of them are from the emulator's engine, not from 1C. */
export interface PerformanceData {
  note: string;
  slowMs: number;
  loads: { generation: number; domContentLoadedMs?: number; loadMs?: number }[];
  calls: { generation: number; name: string; scriptMs: number; layoutMs: number; hostMs: number }[];
  steps: { index: number; kind: string; ms: number }[];
  stalls: { t: number; generation: number; ms: number; during: string }[];
  longestStallMs: number;
}

interface LifecycleMessage {
  lifecycle: "domcontentloaded" | "load";
  docId: string;
}

interface ClickUpdate {
  update: true;
  docId: string;
  seq: number;
  defaultPreventedByPage: boolean;
}

export interface TraceEntry {
  /** ms since the run started */
  t: number;
  /** document generation current when the entry was recorded */
  generation: number;
  type: string;
  [key: string]: unknown;
}

export interface HostIssue {
  id: string;
  severity: "error" | "warning" | "info";
  message: string;
}

/** Delivery policy per click kind, after applying profile measurements over HostConfig. */
export interface ClickPolicy {
  keyboard: "deliver" | "drop";
  nested: "deliver" | "drop";
  script: "deliver" | "drop";
}

const BINDING = "__onecHostOnClick";
const DOC_ID = "__onecHostDocId";
const LOADED = "__onecHostLoadFired";

/** In-page click capture (ES5 string; see simulation.ts for why it's not a serialized function). */
const CLICK_CAPTURE = String.raw`function (cfg) {
  var docId = Math.random().toString(36).slice(2, 10);
  var seq = 0;
  try { Object.defineProperty(window, cfg.docIdGlobal, { value: docId, configurable: true }); } catch (e) {}
  // Lifecycle as the page sees it (Playwright's own page events can arrive out of order for fast documents).
  function lifecycle(name) {
    if (name === "load") { try { Object.defineProperty(window, cfg.loadedGlobal, { value: true, configurable: true }); } catch (e) {} }
    if (typeof window[cfg.binding] === "function") window[cfg.binding]({ lifecycle: name, docId: docId });
  }
  // Main-thread stalls: a 50 ms interval that fires late means the page was busy (script, layout) that long.
  var tick = 50, last = performance.now();
  setInterval(function () {
    var n = performance.now(), gap = n - last - tick;
    last = n;
    if (gap >= cfg.stallMs && typeof window[cfg.binding] === "function") window[cfg.binding]({ stall: Math.round(gap), docId: docId });
  }, tick);
  document.addEventListener("DOMContentLoaded", function () { lifecycle("domcontentloaded"); });
  window.addEventListener("load", function () { lifecycle("load"); });
  document.addEventListener("click", function (e) {
    var t = e.target;
    if (t && t.nodeType !== 1) t = t.parentElement;
    if (!t) return;
    var a = t.closest ? t.closest("a") : null;
    var kind = !e.isTrusted ? "script" : (e.detail === 0 ? "keyboard" : "pointer");
    var nested = !!a && a !== t;
    var policy = kind === "script" ? cfg.policy.script : kind === "keyboard" ? cfg.policy.keyboard : nested ? cfg.policy.nested : "deliver";
    var delivered = policy === "deliver";
    var action = a ? a.getAttribute("data-action") : null;
    var handled = delivered && !!action && (cfg.handled === "*" || cfg.handled.indexOf(action) !== -1);
    if (handled) e.preventDefault();
    var data = {
      kind: kind, nested: nested, delivered: delivered, handled: handled,
      action: action, payload: a ? a.getAttribute("data-payload") : null, href: a ? a.getAttribute("href") : null,
      anchor: a ? { id: a.id || null, className: a.className || "", text: (a.textContent || "").replace(/\s+/g, " ").trim().slice(0, 80) } : null,
      element: { tag: t.tagName.toLowerCase(), id: t.id || null },
      attributes: null,
      docId: docId, seq: ++seq, defaultPreventedByPage: false
    };
    if (cfg.captureAttributes.length) {
      // Read when the click is dispatched (capture phase), from the anchor, or the clicked element if there is none.
      var src = a || t, attrs = {};
      for (var k = 0; k < cfg.captureAttributes.length; k++) attrs[cfg.captureAttributes[k]] = src.getAttribute(cfg.captureAttributes[k]);
      data.attributes = attrs;
    }
    // Report at once, so a click isn't lost if the document is replaced right after it. Whether page
    // listeners cancelled the event is only known after dispatch, so it follows in a second message.
    if (typeof window[cfg.binding] !== "function") return;
    window[cfg.binding](data);
    setTimeout(function () {
      if (e.defaultPrevented && !handled) window[cfg.binding]({ update: true, docId: docId, seq: data.seq, defaultPreventedByPage: true });
    }, 0);
  }, true);
}`;

/** In-page part of a host call (ES5 string, same reason as CLICK_CAPTURE). */
const CALL_PAGE_FUNCTION = String.raw`function (req) {
  function revive(v) {
    if (v && typeof v === "object" && !Array.isArray(v) && v.$undefined === true) return undefined;
    if (Array.isArray(v)) return v.map(revive);
    return v;
  }
  var parts = req.name.split(".");
  var owner = window;
  for (var i = 0; i < parts.length - 1; i++) {
    owner = owner == null ? owner : owner[parts[i]];
    if (owner == null) return { outcome: "missing-function" };
  }
  var fn = owner == null ? undefined : owner[parts[parts.length - 1]];
  if (typeof fn !== "function") return { outcome: "missing-function" };
  try {
    var t0 = performance.now();
    var value = fn.apply(owner, req.args.map(revive));
    var t1 = performance.now();
    // Force style and layout now, so the cost of what the call changed is measured with it.
    if (document.body) void document.body.offsetHeight;
    var t2 = performance.now();
    var type = value === null ? "null" : typeof value;
    var primitive = value === null || type === "undefined" || type === "string" || type === "number" || type === "boolean";
    return { outcome: "ok", resultType: type, value: primitive ? (value === undefined ? null : value) : String(value), primitive: primitive,
      scriptMs: Math.round((t1 - t0) * 10) / 10, layoutMs: Math.round((t2 - t1) * 10) / 10 };
  } catch (e) {
    return { outcome: "page-exception", message: String(e && e.message || e) };
  }
}`;

/** Steps that reach the document from BSL. */
const HOST_DOM_STEPS = new Set(["call", "getElementById", "setInnerHTML", "setValue", "setClassName", "setStyleDisplay"]);

/** What the field shows after navigating to a string that isn't HTML (stands in for the platform's error page). */
const URL_ERROR_PAGE = "<html><head><title>Navigation error</title></head><body><h3>Couldn't resolve host name</h3><p>onec-html: the field loaded the assigned string as a URL because it has no &lt;html tag.</p></body></html>";

const FEATURE_FOR_KIND = {
  keyboard: "bridge.onClick.keyboard",
  nested: "bridge.onClick.nested",
  script: "bridge.onClick.elementClick",
} as const;

export function clickPolicy(profile: Profile, config: HostConfig): ClickPolicy {
  const fromProfile = (featureId: string, fallback: "deliver" | "drop") => {
    const s = statusOf(profile, featureId).status;
    return s === "pass" ? "deliver" : s === "fail" || s === "blocked-by-host" ? "drop" : fallback;
  };
  return {
    keyboard: fromProfile(FEATURE_FOR_KIND.keyboard, config.unprovenClicks),
    nested: fromProfile(FEATURE_FOR_KIND.nested, config.unprovenClicks),
    script: fromProfile(FEATURE_FOR_KIND.script, config.scriptClicks),
  };
}

/** JSON can't carry undefined: {"$undefined": true} stands for 1C Неопределено passed as undefined. */
function reviveArgs(args: unknown[]): unknown {
  return JSON.parse(JSON.stringify(args ?? []));
}

const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

export interface MockHostOptions {
  context: BrowserContext;
  page: Page;
  profile: Profile;
  scenario?: Scenario;
  mode: "generated" | "template" | "url";
  server?: StaticServer;
  /** Template mode: URL path the document is served under. */
  templatePath?: string;
  url?: string;
  started?: number;
  /** Calls and main-thread stalls at or above this many ms are reported as slow. Default 300. */
  slowMs?: number;
  /** Resolves {"$json"/"$data": name, count} in steps. */
  data?: TestData;
  /** Called for every trace entry and new issue (live preview log). */
  onEvent?: (e: { kind: "trace"; entry: TraceEntry } | { kind: "issue"; issue: HostIssue }) => void;
}

export class MockHost {
  readonly config: HostConfig;
  /** Host options whose values come from the profile's measured host behaviour. */
  readonly fromProfile: string[];
  readonly policy: ClickPolicy;
  readonly trace: TraceEntry[] = [];
  readonly issues: HostIssue[] = [];
  readonly clicks: ClickData[] = [];
  generation = 0;
  private docIds = new Map<string, number>();
  private queue: Promise<void> = Promise.resolve();
  private pending = 0;
  private loading = false;
  private readonly page: Page;
  private readonly opts: MockHostOptions;
  private readonly started: number;
  private lastFocus = "";
  private readonly captureScript: string;
  /** Values kept by steps with "as" (and the scenario's initial "vars"). */
  readonly vars: Record<string, unknown>;
  readonly perf: PerformanceData;
  private loadStarted = 0;
  private currentStep = "load";
  /** The string the field was last given (generated and template modes). */
  private fieldHtml: string | undefined;
  /** Inside an onClick / onDocumentComplete reaction (a BSL handler). */
  private inReaction = false;
  /** A replacement assigned in the running handler that loads once it returns (replaceTiming after-handler). */
  private deferredReplace: { html: string | undefined } | undefined;

  private constructor(opts: MockHostOptions) {
    this.opts = opts;
    this.page = opts.page;
    this.started = opts.started ?? Date.now();
    const measured = opts.profile.host ?? {};
    this.fromProfile = [];
    const fromProfile: Partial<HostConfig> = {};
    if (measured.documentComplete) fromProfile.documentComplete = measured.documentComplete;
    if (measured.replace) fromProfile.replace = measured.replace;
    if (measured.stringWithoutHtmlTag) fromProfile.stringWithoutHtmlTag = measured.stringWithoutHtmlTag;
    if (measured.sameHtml) fromProfile.sameHtml = measured.sameHtml;
    if (measured.replaceTiming) fromProfile.replaceTiming = measured.replaceTiming;
    for (const k of Object.keys(fromProfile)) if (!(opts.scenario?.host && k in opts.scenario.host)) this.fromProfile.push(k);
    this.config = { ...DEFAULT_HOST_CONFIG, ...fromProfile, ...(opts.scenario?.host ?? {}) };
    this.policy = clickPolicy(opts.profile, this.config);
    const decided = (id: string) => ["pass", "fail", "blocked-by-host"].includes(statusOf(opts.profile, id).status);
    if (decided(FEATURE_FOR_KIND.script)) this.fromProfile.push("scriptClicks");
    if (decided(FEATURE_FOR_KIND.keyboard) || decided(FEATURE_FOR_KIND.nested)) this.fromProfile.push("unprovenClicks");
    this.vars = { ...(opts.scenario?.vars ?? {}) };
    this.perf = {
      note: "Timings come from Playwright WebKit on this machine. 1C's V8WebKit is an older engine and usually slower: compare sizes and versions, don't read these as 1C numbers.",
      slowMs: opts.slowMs ?? 300,
      loads: [],
      calls: [],
      steps: [],
      stalls: [],
      longestStallMs: 0,
    };
    const cfg = JSON.stringify({ binding: BINDING, docIdGlobal: DOC_ID, loadedGlobal: LOADED, stallMs: 50, captureAttributes: this.config.captureAttributes, handled: this.config.handledActions, policy: this.policy });
    this.captureScript = `(${CLICK_CAPTURE})(${cfg});`;
  }

  /** Install click capture and listeners. Call before the first load. */
  static async attach(opts: MockHostOptions): Promise<MockHost> {
    const host = new MockHost(opts);
    await opts.context.exposeBinding(BINDING, (_source, data: ClickData | ClickUpdate | LifecycleMessage | StallMessage) =>
      "stall" in data ? host.onStall(data) : "lifecycle" in data ? host.onLifecycle(data) : "update" in data ? host.onClickUpdate(data) : host.onClick(data),
    );
    await opts.context.addInitScript({ content: host.captureScript });
    opts.page.on("framenavigated", (frame) => {
      if (frame !== opts.page.mainFrame()) return;
      const url = frame.url();
      host.record("navigation", { url, byHost: host.loading });
      if (!host.loading && !/^(about:blank|data:)/.test(url) && !(opts.server && url.startsWith(opts.server.origin + encodeURI(opts.templatePath ?? "")))) {
        host.issue("run.navigatedAway", "warning", `The document navigated to ${url}. An unhandled link replaced the page; in 1C the field would navigate too.`);
      }
    });
    return host;
  }

  private now(): number {
    return Date.now() - this.started;
  }

  record(type: string, data: Record<string, unknown>): void {
    const entry = { t: this.now(), generation: this.generation, ...data, type };
    this.trace.push(entry);
    this.opts.onEvent?.({ kind: "trace", entry });
  }

  issue(id: string, severity: HostIssue["severity"], message: string): void {
    if (this.issues.some((i) => i.id === id && i.message === message)) return;
    this.issues.push({ id, severity, message });
    this.opts.onEvent?.({ kind: "issue", issue: { id, severity, message } });
  }

  /**
   * Load (generation 1) or replace the document. Waits for the configured readiness and fires DocumentComplete.
   * Reactions it queues run afterwards; call idle() to wait for them.
   */
  async load(html: string | undefined): Promise<void> {
    const { mode } = this.opts;
    const isString = mode !== "url" && html !== undefined;
    if (isString && this.generation > 0 && html === this.fieldHtml && this.config.sameHtml === "no-reload") {
      this.record("replace-document", { mode, skipped: "same-html" });
      this.issue(
        "run.sameHtmlNoReload",
        "warning",
        `The field was set to the HTML string it already has. 1C keeps the current document (and its state) and doesn't fire ДокументСформирован${this.fromProfile.includes("sameHtml") ? " (measured in this profile)" : " (measured in 8.3.27)"}. Change the string (e.g. a version comment) when you need a fresh document, or update the page through its functions instead.`,
      );
      return;
    }
    const asUrl = isString && !/<html/i.test(html!) && this.config.stringWithoutHtmlTag === "loads-as-url";
    this.fieldHtml = isString ? html : undefined;
    this.generation++;
    this.loadStarted = Date.now();
    this.perf.loads.push({ generation: this.generation });
    this.loading = true;
    this.record(this.generation === 1 ? "load-document" : "replace-document", { mode, replace: this.generation === 1 ? undefined : this.config.replace, ...(asUrl ? { loadedAsUrl: true } : {}) });
    if (asUrl)
      this.issue(
        "run.loadedAsUrl",
        "error",
        `Generation ${this.generation}: the string has no <html, so 1C navigates to it as a URL and shows a "couldn't resolve host" page instead of the page${this.fromProfile.includes("stringWithoutHtmlTag") ? " (measured in this profile)" : " (measured in 8.3.27)"}. Wrap the content in <html>…</html>; a doctype, <head> or <body> alone is not enough.`,
      );
    const waitUntil = this.config.documentComplete === "domcontentloaded" ? "domcontentloaded" : "load";
    try {
      if (asUrl) {
        await this.page.goto(`data:text/html;charset=utf-8;base64,${Buffer.from(URL_ERROR_PAGE, "utf8").toString("base64")}`, { waitUntil });
      } else if (mode === "generated") {
        if (this.generation > 1 && this.config.replace === "document-write") {
          // Same window, new document. document.open() drops every listener, so reinstall click capture.
          await this.page.evaluate((h) => {
            document.open();
            document.write(h);
            document.close();
          }, html ?? "");
          await this.page.evaluate(this.captureScript);
        } else {
          // A data: URL is a fresh document and window with an opaque origin and no usable base URL,
          // the closest browser analogue of an HTML string handed to the field. (page.setContent would
          // document.open() into about:blank, which drops listeners installed by init scripts.)
          await this.page.goto(`data:text/html;charset=utf-8;base64,${Buffer.from(html ?? "", "utf8").toString("base64")}`, { waitUntil });
        }
      } else if (mode === "template") {
        if (html !== undefined) this.opts.server!.setOverride(this.opts.templatePath!, html);
        await this.page.goto(this.opts.server!.origin + encodeURI(this.opts.templatePath!), { waitUntil });
      } else {
        await this.page.goto(this.opts.url!, { waitUntil });
      }
    } finally {
      this.loading = false;
    }
    const docId = await this.page.evaluate((g) => (window as unknown as Record<string, string>)[g], DOC_ID).catch(() => undefined);
    if (docId) this.docIds.set(docId, this.generation);
    this.record("document-ready", { docId, waitedFor: waitUntil });
    await this.trackFocus();

    if (this.config.documentComplete !== "none") {
      if (this.config.documentCompleteDelayMs > 0) await sleep(this.config.documentCompleteDelayMs);
      const loadFired = await this.page.evaluate((g) => Boolean((window as unknown as Record<string, unknown>)[g]), LOADED).catch(() => undefined);
      this.record("DocumentComplete", {
        timing: `after ${waitUntil}${this.config.documentCompleteDelayMs ? ` + ${this.config.documentCompleteDelayMs}ms` : ""}`,
        source: this.fromProfile.includes("documentComplete") ? "measured" : "assumed",
        loadAlreadyFired: loadFired,
      });
      const r = this.opts.scenario?.onDocumentComplete;
      if (r) this.enqueue(r, `onDocumentComplete (generation ${this.generation})`, {});
    }
    // No idle() here: load() also runs inside reactions (replaceDocument), where waiting on the queue would deadlock.
  }

  private onLifecycle(m: LifecycleMessage): void {
    this.record(m.lifecycle, { docId: m.docId });
    const entry = this.perf.loads.find((l) => l.generation === this.generation);
    if (entry) entry[m.lifecycle === "load" ? "loadMs" : "domContentLoadedMs"] = Date.now() - this.loadStarted;
  }

  private onStall(m: StallMessage): void {
    const stall = { t: this.now(), generation: this.docIds.get(m.docId) ?? this.generation, ms: m.stall, during: this.currentStep };
    this.perf.stalls.push(stall);
    this.perf.longestStallMs = Math.max(this.perf.longestStallMs, m.stall);
    this.record("stall", { ms: m.stall, during: this.currentStep });
    if (m.stall >= this.perf.slowMs)
      this.issue("run.mainThreadStall", "warning", `The page's main thread was busy for ${m.stall} ms during ${this.currentStep} (generation ${stall.generation}); the field can't react to input meanwhile.`);
  }

  private onClickUpdate(u: ClickUpdate): void {
    const click = this.clicks.find((c) => c.docId === u.docId && c.seq === u.seq);
    if (click) click.defaultPreventedByPage = u.defaultPreventedByPage;
    this.record("click-update", { docId: u.docId, seq: u.seq, defaultPreventedByPage: u.defaultPreventedByPage });
  }

  /** Called from the page binding. */
  private onClick(data: ClickData): void {
    this.clicks.push(data);
    const gen = this.docIds.get(data.docId);
    this.record("click", { ...data, documentGeneration: gen });
    const featureId = data.kind === "script" ? FEATURE_FOR_KIND.script : data.kind === "keyboard" ? FEATURE_FOR_KIND.keyboard : data.nested ? FEATURE_FOR_KIND.nested : undefined;
    if (featureId && data.action) {
      const status = statusOf(this.opts.profile, featureId).status;
      if (status !== "pass") {
        const what = data.kind === "script" ? "A scripted click (element.click() or dispatchEvent)" : data.kind === "keyboard" ? "Keyboard activation" : "A click on an element nested in the anchor";
        this.issue(
          "run.unprovenClick",
          "warning",
          `${what} on data-action="${data.action}" was ${data.delivered ? "delivered to" : "dropped before"} OnClick by assumption (${featureId} is ${status}). Check this in real 1C before relying on it.`,
        );
      }
    }
    const navigatesAway =
      !data.handled && !!data.href && !/^javascript:/i.test(data.href) && this.opts.profile.host?.unhandledLinkNavigation === "replaces-document";
    if (navigatesAway) this.loseDocument(data);
    if (!data.delivered) return;
    this.record("OnClick", { action: data.action, href: data.href, standardProcessing: !data.handled, ...(data.attributes ? { attributes: data.attributes } : {}) });
    if (data.action && !data.handled) {
      this.issue("run.unhandledAction", "warning", `OnClick got data-action="${data.action}", but the host doesn't handle it, so standard navigation to ${data.href ?? "(no href)"} goes ahead.`);
    }
    if (!data.handled || !data.action) return;
    const reaction = this.opts.scenario?.onClick?.[data.action] ?? this.opts.scenario?.onClick?.["*"];
    const attrVars = Object.fromEntries(Object.entries(data.attributes ?? {}).map(([k, v]) => [`$attr.${k}`, v ?? ""]));
    if (reaction) this.enqueue(reaction, `onClick ${data.action}`, { $action: data.action, $payload: data.payload ?? "", $href: data.href ?? "", ...attrVars }, gen);
  }

  /**
   * Measured in 1C: a link click left to standard processing navigates the field away from the
   * generated document (to the infobase URL), even for href="#x". The page and its state are gone.
   */
  private loseDocument(data: ClickData): void {
    this.issue(
      "run.documentLost",
      "error",
      `Clicking <a href="${data.href}">${data.action ? ` (data-action="${data.action}")` : ""} without СтандартнаяОбработка = Ложь navigates the 1C HTML field away from the document (measured in this profile). The page and its state are lost. Cancel standard processing in ПриНажатии, or don't use an <a href> for it.`,
    );
    this.pending++;
    this.queue = this.queue
      .then(async () => {
        this.loading = true;
        try {
          await this.page.goto("about:blank");
        } finally {
          this.loading = false;
        }
        this.record("document-lost", { href: data.href, anchorId: data.anchor?.id ?? null });
        this.fieldHtml = undefined; // not measured: whether 1C would reload the same string now
      })
      .catch((err) => this.issue("run.reactionFailed", "error", `simulated navigation failed: ${(err as Error).message}`))
      .finally(() => {
        this.pending--;
      });
  }

  private enqueue(reaction: Reaction, label: string, vars: Record<string, unknown>, sourceGeneration?: number): void {
    this.pending++;
    this.queue = this.queue
      .then(async () => {
        if (reaction.delayMs) await sleep(reaction.delayMs);
        if (sourceGeneration !== undefined && sourceGeneration !== this.generation) {
          this.issue("run.staleReaction", "info", `${label} came from document generation ${sourceGeneration} and ran after the document was replaced (now ${this.generation}). The page and host must ignore stale responses.`);
        }
        this.record("reaction-start", { label });
        const outer = this.currentStep;
        this.currentStep = label;
        this.inReaction = true;
        this.deferredReplace = undefined;
        try {
          for (const step of reaction.steps) await this.runStep(step, label, vars);
        } finally {
          this.currentStep = outer;
          this.inReaction = false;
        }
        this.record("reaction-end", { label });
        // The handler returned: a replacement it assigned loads now.
        const deferred = this.deferredReplace as { html: string | undefined } | undefined; // set by runStep
        this.deferredReplace = undefined;
        if (deferred) await this.load(deferred.html);
      })
      .catch((err) => {
        this.issue("run.reactionFailed", "error", `${label} failed: ${(err as Error).message}`);
      })
      .finally(() => {
        this.pending--;
      });
  }

  /** Wait until all queued reactions (including ones triggered by them) have finished. */
  async idle(): Promise<void> {
    for (let i = 0; i < 50; i++) {
      await this.queue;
      await sleep(20); // let click bindings from the last step arrive
      await this.queue;
      if (this.pending === 0) return;
    }
  }

  async runSteps(steps: Step[], label = "steps"): Promise<void> {
    for (const [index, step] of steps.entries()) {
      const kind = stepKind(step);
      this.currentStep = `step ${index + 1} (${kind})`;
      const t0 = Date.now();
      await this.runStep(step, label);
      if (!step.async) await this.idle();
      this.perf.steps.push({ index: index + 1, kind, ms: Date.now() - t0 });
    }
    this.currentStep = "after the steps";
  }

  private async trackFocus(): Promise<void> {
    const f = await this.page
      .evaluate(() => {
        const el = document.activeElement as (HTMLElement & { selectionStart?: number | null; selectionEnd?: number | null }) | null;
        if (!el || el === document.body) return null;
        return { tag: el.tagName.toLowerCase(), id: el.id || null, name: el.getAttribute("name"), selectionStart: el.selectionStart ?? null, selectionEnd: el.selectionEnd ?? null };
      })
      .catch(() => null);
    const key = JSON.stringify(f);
    if (key !== this.lastFocus) {
      this.lastFocus = key;
      this.record("focus", { element: f });
    }
  }

  async runStep(original: Step, label = "steps", eventVars: Record<string, unknown> = {}): Promise<unknown> {
    const refs: Record<string, unknown> = { ...Object.fromEntries(Object.entries(this.vars).map(([k, v]) => ["$" + k, v])), ...eventVars };
    let step = substitute(original, refs) as Step;
    if (this.opts.data) step = (await this.opts.data.resolve(step)) as Step;
    const kind = stepKind(step);
    const s = step as Record<string, any>;
    const page = this.page;
    this.record("step", { source: label, step: original });
    if (this.deferredReplace && HOST_DOM_STEPS.has(kind))
      this.issue(
        "run.callBeforeReplace",
        "warning",
        `${label}: ${kind}${kind === "call" ? ` ${s.call}` : ""} ran on the old document (generation ${this.generation}). A replacement assigned earlier in the same handler loads only after the handler returns${this.fromProfile.includes("replaceTiming") ? " (measured in this profile)" : " (measured in 8.3.27)"}. Do this in onDocumentComplete (ДокументСформирован) of the new document instead.`,
      );
    let result: unknown;
    switch (kind) {
      case "click":
        await page.click(s.click);
        break;
      case "keyDown":
        // A second keyDown of a key that is still down sends an auto-repeat keydown (event.repeat = true).
        if (s.on) {
          await page.focus(s.on);
          await this.checkFocus(s.on, "keyDown " + s.keyDown);
        }
        await page.keyboard.down(s.keyDown);
        break;
      case "keyUp":
        await page.keyboard.up(s.keyUp);
        break;
      case "press":
        if (s.on) {
          await page.focus(s.on);
          await this.checkFocus(s.on, "press " + s.press);
          await page.keyboard.press(s.press);
        } else await page.keyboard.press(s.press);
        break;
      case "type":
        if (s.into) await page.locator(s.into).pressSequentially(s.type);
        else await page.keyboard.type(s.type); // the focused element, caret kept
        break;
      case "fill":
        await page.locator(s.into).fill(s.fill);
        break;
      case "focus":
        await page.focus(s.focus);
        await this.checkFocus(s.focus, "focus");
        break;
      case "scroll":
        result = await page.evaluate(
          ({ sel, top, left }) => {
            const el = sel === "document" ? document.scrollingElement : document.querySelector(sel);
            if (!el) throw new Error("scroll: no element matches " + sel);
            if (top !== undefined) el.scrollTop = top;
            if (left !== undefined) el.scrollLeft = left;
            return { scrollTop: el.scrollTop, scrollLeft: el.scrollLeft, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight };
          },
          { sel: s.scroll as string, top: s.top as number | undefined, left: s.left as number | undefined },
        );
        await sleep(30); // let the scroll event reach page listeners
        break;
      case "resize": {
        const size = parseViewport(s.resize, page.viewportSize() ?? { width: 641, height: 759 });
        await page.setViewportSize(size);
        await sleep(30);
        result = size;
        break;
      }
      case "scriptClick":
        await page.$eval(s.scriptClick, (el) => (el as HTMLElement).click());
        break;
      case "dispatchClick":
        await page.$eval(s.dispatchClick, (el) => el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })));
        break;
      case "call":
        result = await this.callPageFunction(s.call, s.args ?? []);
        break;
      case "getElementById":
        result = await this.getElementById(s.getElementById);
        break;
      case "setInnerHTML":
        result = await this.setProperty(s.setInnerHTML.id, "innerHTML", s.setInnerHTML.html);
        break;
      case "setValue":
        result = await this.setProperty(s.setValue.id, "value", s.setValue.value);
        break;
      case "setClassName":
        result = await this.setProperty(s.setClassName.id, "className", s.setClassName.value);
        break;
      case "setStyleDisplay":
        result = await this.setProperty(s.setStyleDisplay.id, "style.display", s.setStyleDisplay.value);
        break;
      case "replaceDocument": {
        const html = s.replaceDocument.file ? readFileSync(s.replaceDocument.file, "utf8") : s.replaceDocument.html;
        // The same string again is a no-op at once (sameHtml), so there's nothing to defer.
        const same = this.opts.mode !== "url" && html !== undefined && html === this.fieldHtml && this.config.sameHtml === "no-reload";
        if (this.inReaction && this.config.replaceTiming === "after-handler" && !same) {
          this.deferredReplace = { html };
          this.record("replace-deferred", { until: "the handler returns" });
          result = { deferred: true };
        } else await this.load(html);
        break;
      }
      case "wait":
        await sleep(s.wait);
        break;
      case "snapshot":
        result = await this.snapshot(s.snapshot);
        break;
      case "screenshot":
        await page.screenshot({ path: s.screenshot });
        result = { path: s.screenshot };
        break;
    }
    await this.trackFocus();
    if (step.as) this.vars[step.as] = kind === "call" ? (result as { value?: unknown }).value : result;
    return result;
  }

  /** Playwright's focus silently does nothing on elements that can't take focus (e.g. <a> without href or tabindex). */
  private async checkFocus(selector: string, what: string): Promise<void> {
    const state = await this.page.evaluate((sel) => {
      const el = document.querySelector(sel);
      return { focused: !!el && document.activeElement === el, link: el?.tagName === "A" };
    }, selector);
    if (state.focused) return;
    this.issue(
      "run.focusNotApplied",
      "warning",
      what + ": " + selector + " did not get focus, so keys went to the document instead." +
        (state.link
          ? ' An <a> without href or tabindex can\'t take focus, so keyboard users can\'t reach it. Give it href="#" (and cancel it in ПриНажатии) or tabindex="0". Keyboard activation of links (bridge.onClick.keyboard) is not measured in 1C yet; check it in real 1C.'
          : " The element may be hidden, disabled or not focusable."),
    );
  }

  // --- BSL → HTML ---------------------------------------------------------------------------

  /** Like Элементы.Поле.Документ.defaultView.<name>(args). Resolves dotted paths on window. */
  async callPageFunction(name: string, args: unknown[]): Promise<unknown> {
    type CallOutcome =
      | { outcome: "ok"; resultType: string; value: unknown; primitive: boolean }
      | { outcome: "missing-function" }
      | { outcome: "page-exception"; message: string }
      | { outcome: "host-error"; message: string };
    const callStarted = Date.now();
    const out: CallOutcome = await this.page
      .evaluate(`(${CALL_PAGE_FUNCTION})(${JSON.stringify({ name, args: reviveArgs(args) })})`)
      .then((r) => r as CallOutcome)
      .catch((e: Error) => ({ outcome: "host-error" as const, message: e.message }));
    this.record("call", { name, args: shorten(args), ...out });
    if (out.outcome === "ok") {
      const scriptMs = (out as { scriptMs?: number }).scriptMs ?? 0;
      const layoutMs = (out as { layoutMs?: number }).layoutMs ?? 0;
      this.perf.calls.push({ generation: this.generation, name, scriptMs, layoutMs, hostMs: Date.now() - callStarted });
      if (scriptMs + layoutMs >= this.perf.slowMs)
        this.issue("run.slowCall", "warning", `${name}() took ${Math.round(scriptMs)} ms of script and ${Math.round(layoutMs)} ms of layout in generation ${this.generation}.`);
    }
    if (out.outcome === "missing-function") this.issue("run.callMissingFunction", "error", `Host called ${name}(), but the page has no such function in generation ${this.generation}.`);
    if (out.outcome === "page-exception") this.issue("run.callException", "error", `Host call ${name}() threw: ${out.message}`);
    if (out.outcome === "ok" && !out.primitive)
      this.issue("run.callNonPrimitiveResult", "warning", `${name}() returned a ${out.resultType}. Return primitives or a JSON string; converting objects to 1C values is not verified.`);
    return out;
  }

  /** Like Документ.getElementById(id): a snapshot of the node, or a missing-node outcome. */
  async getElementById(id: string): Promise<unknown> {
    const out = await this.page
      .evaluate((id) => {
        const el = document.getElementById(id) as (HTMLElement & { value?: string }) | null;
        if (!el) return { outcome: "missing-node" as const };
        const r = el.getBoundingClientRect();
        return {
          outcome: "ok" as const,
          tag: el.tagName.toLowerCase(),
          className: el.className,
          value: el.value ?? null,
          display: el.style.display,
          text: (el.textContent ?? "").slice(0, 200),
          rect: { x: r.x, y: r.y, width: r.width, height: r.height },
          offsetWidth: el.offsetWidth,
          offsetHeight: el.offsetHeight,
          scrollTop: el.scrollTop,
        };
      }, id)
      .catch((e: Error) => ({ outcome: "host-error" as const, message: e.message }));
    this.record("getElementById", { id, ...out });
    if (out.outcome === "missing-node") this.issue("run.hostMissingNode", "warning", `Host looked up #${id}, but it doesn't exist in generation ${this.generation}.`);
    return out;
  }

  /** Measured host writes: innerHTML (div/tbody), input value, className, style.display. */
  async setProperty(id: string, property: "innerHTML" | "value" | "className" | "style.display", value: string): Promise<unknown> {
    const out = await this.page
      .evaluate(
        ({ id, property, value }) => {
          const el = document.getElementById(id) as (HTMLElement & Record<string, unknown>) | null;
          if (!el) return { outcome: "missing-node" as const };
          if (property === "style.display") el.style.display = value;
          else el[property] = value;
          return { outcome: "ok" as const, tag: el.tagName.toLowerCase() };
        },
        { id, property, value },
      )
      .catch((e: Error) => ({ outcome: "host-error" as const, message: e.message }));
    this.record("set", { id, property, ...out });
    if (out.outcome === "missing-node") this.issue("run.hostMissingNode", "warning", `Host wrote ${property} of #${id}, but it doesn't exist in generation ${this.generation}.`);
    return out;
  }

  /** Values of form controls, focus and scroll offsets, for comparing before/after regeneration. */
  async snapshot(label: string): Promise<unknown> {
    const snap = await this.page.evaluate(() => {
      const controls = Array.from(document.querySelectorAll("input, select, textarea")).map((el) => {
        const c = el as HTMLInputElement;
        return { id: c.id || null, name: c.getAttribute("name"), type: c.type, value: c.value, disabled: c.disabled, readOnly: c.readOnly ?? false };
      });
      const scrollers = Array.from(document.querySelectorAll("[id]"))
        .filter((el) => el.scrollTop > 0 || el.scrollLeft > 0)
        .map((el) => ({ id: el.id, scrollTop: el.scrollTop, scrollLeft: el.scrollLeft }));
      const a = document.activeElement as HTMLInputElement | null;
      return {
        controls,
        focus: a && a !== document.body ? { tag: a.tagName.toLowerCase(), id: a.id || null, selectionStart: a.selectionStart ?? null, selectionEnd: a.selectionEnd ?? null } : null,
        scroll: { body: document.body ? document.body.scrollTop : 0, documentElement: document.documentElement.scrollTop, containers: scrollers },
      };
    });
    this.record("snapshot", { label, ...snap });
    return snap;
  }

  summary(): Record<string, unknown> {
    const delivered = this.clicks.filter((c) => c.delivered).length;
    return {
      config: this.config,
      clickPolicy: this.policy,
      generations: this.generation,
      clicks: { total: this.clicks.length, delivered, handled: this.clicks.filter((c) => c.handled).length },
      measuredFromProfile: this.fromProfile,
      assumptions: [
        `DocumentComplete fires after ${this.config.documentComplete}${this.config.documentCompleteDelayMs ? ` + ${this.config.documentCompleteDelayMs}ms` : ""} (${this.fromProfile.includes("documentComplete") ? "measured in profile" : "real order not measured"})`,
        `document replacement: ${this.config.replace} (${this.fromProfile.includes("replace") ? "measured in profile" : "not measured"})`,
        `a string without <html: ${this.config.stringWithoutHtmlTag}; the same string again: ${this.config.sameHtml}; a replacement inside a handler loads: ${this.config.replaceTiming} (${["stringWithoutHtmlTag", "sameHtml", "replaceTiming"].every((k) => this.fromProfile.includes(k)) ? "measured in profile" : "not measured in this profile; 8.3.27 measured loads-as-url / no-reload / after-handler"})`,
        `keyboard/nested/scripted clicks: ${this.policy.keyboard}/${this.policy.nested}/${this.policy.script} (clickPolicy is what applies; profile measurements override the scriptClicks/unprovenClicks options)`,
        "the emulator fires DocumentComplete as soon as it can after the chosen event but can't hold back load: for a fast document load may already have fired (see loadAlreadyFired), while in 1C DocumentComplete comes before load",
        "BSL value conversion: JSON values only; {\"$undefined\": true} stands for Неопределено",
      ],
    };
  }
}

/** Keep big test-data arguments out of the trace. */
function shorten(value: unknown): unknown {
  if (typeof value === "string" && value.length > 300) return `<string, ${value.length} chars: ${value.slice(0, 80)}…>`;
  if (Array.isArray(value)) return value.length > 50 ? `<array, ${value.length} items>` : value.map(shorten);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shorten(v)]));
  return value;
}

function substitute(value: unknown, vars: Record<string, unknown>): unknown {
  if (typeof value === "string") return value in vars ? vars[value] : value;
  if (Array.isArray(value)) return value.map((v) => substitute(v, vars));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, substitute(v, vars)]));
  return value;
}
