// Turns a probe report (from the 1C external data processor) into target profiles.
import { loadCatalog, type FeatureResult, type HostBehaviour, type Profile } from "../data.js";

interface PageReport {
  probeVersion: string;
  variant: "quirks" | "standards";
  meta: {
    userAgent: string;
    compatMode: string;
    doctype: string;
    viewport: { width: number; height: number; devicePixelRatio: number };
    location: { protocol: string; origin: string; href: string };
    previousWindowName: string;
    globalMarkerFromPreviousDocument: boolean;
    language: string;
  };
  results: Record<string, FeatureResult>;
  timeline: { t: number; name: string; afterDOMContentLoaded?: boolean; afterLoad?: boolean; active?: string | null; anchorId?: string }[];
  buttonClicks?: { t: number; isTrusted: boolean; detail: number; viaKey: "Enter" | "Space" | null }[];
  clicks: { anchorId: string; targetId: string | null; isTrusted: boolean; detail: number; viaEnter?: boolean; hashAfter?: string; listenerSeq?: number }[];
  hostMarks: { anchorId: string; elementId: string | null }[];
  errors: { message: string }[];
  complete: boolean;
}

interface HostEvent {
  t: number;
  generation: number;
  type: string;
  anchorId?: string | null;
  elementId?: string | null;
  href?: string | null;
  eventDataKeys?: string;
  standardProcessing?: boolean;
  [k: string]: unknown;
}

interface HostReport {
  probeVersion: string;
  platform: string;
  platformType: string;
  osVersion: string;
  client: Profile["target"]["client"];
  compatibilityMode: string;
  locale: string;
  source: string;
  results: Record<string, FeatureResult & { arguments?: Record<string, string>; results?: Record<string, string> }>;
  events: HostEvent[];
}

export interface ProbeReport {
  probeVersion: string;
  kind: "onec-probe";
  host: HostReport;
  pageQuirks: PageReport | null;
  pageStandards: PageReport | null;
}

export interface ImportResult {
  profiles: Profile[];
  warnings: string[];
}

interface ClickFacts {
  trusted: boolean;
  detail: number;
  targetId: string | null;
  /** The page saw Enter on this anchor just before the click (probe page v1 with keydown tracking). */
  viaEnter: boolean;
}

/**
 * Click tests: anchor on the probe page → catalog feature, and how the click must have been made.
 * The same check runs on the page's own record and on the event data 1C passed to ПриНажатии, so a
 * mouse click on the "keyboard" link doesn't count as a keyboard activation.
 */
const CLICK_TESTS: { featureId: string; anchorId: string; how: string; check: (c: ClickFacts) => boolean }[] = [
  { featureId: "bridge.onClick.anchor", anchorId: "probe-click-plain", how: "a mouse click on the anchor", check: (c) => c.trusted && c.detail > 0 && !c.viaEnter && c.targetId === "probe-click-plain" },
  { featureId: "bridge.onClick.nested", anchorId: "probe-click-nested", how: "a mouse click on a <span> inside the anchor", check: (c) => c.trusted && c.detail > 0 && !c.viaEnter && c.targetId === "probe-click-nested-icon" },
  // V8WebKit reports Event.detail = 1 for Enter too, so the page's keydown record decides when present.
  { featureId: "bridge.onClick.keyboard", anchorId: "probe-click-keyboard", how: "Enter on the focused anchor", check: (c) => c.trusted && (c.detail === 0 || c.viaEnter) },
  { featureId: "bridge.onClick.elementClick", anchorId: "probe-click-script", how: "element.click()", check: (c) => !c.trusted },
  { featureId: "bridge.onClick.dispatchEvent", anchorId: "probe-click-dispatch", how: "dispatchEvent(new MouseEvent('click'))", check: (c) => !c.trusted },
];

/** 1C stringifies booleans in the client's language ("Да"/"Нет"). */
const truthy = (v: unknown) => /^(да|true|yes|истина)$/i.test(String(v ?? ""));

function hostFacts(e: HostEvent, page: PageReport): ClickFacts {
  // Match the page's record of the same click (same anchor, nearest in order) for the Enter flag.
  const viaEnter = page.clicks.some((c) => c.anchorId === e.anchorId && c.viaEnter === true);
  return { trusted: truthy(e["eventIsTrusted"]), detail: Number(e["eventDetail"] ?? NaN), targetId: (e.elementId as string | null) ?? null, viaEnter };
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9.]+/g, "-").replace(/^-+|-+$/g, "");
}

function osSlug(platformType: string): string {
  const t = platformType.toLowerCase();
  const os = t.includes("windows") ? "win" : t.includes("linux") ? "linux" : t.includes("mac") ? "mac" : t.includes("android") ? "android" : t.includes("ios") ? "ios" : slug(t);
  const arch = /x86_64|x64|amd64/.test(t) ? "x64" : /x86/.test(t) ? "x86" : /arm64|aarch64/.test(t) ? "arm64" : "";
  return arch ? `${os}-${arch}` : os;
}

/** Hide the local infobase path inside e1c:// URLs. */
export function scrubHref(href: string): string {
  return href.replace(/^(e1c:\/\/[a-z]+\/)[^#?]*/i, "$1<infobase>");
}

export function importProbeReport(report: ProbeReport, options: { id?: string; date?: string } = {}): ImportResult {
  if (report.kind !== "onec-probe") throw new Error('Not a probe report (expected kind "onec-probe")');
  const warnings: string[] = [];
  const known = new Set(loadCatalog().features.map((f) => f.id));
  const host = report.host;
  if ((host as unknown as { serializationError?: string }).serializationError) throw new Error(`Host report failed to serialize in 1C: ${(host as unknown as { serializationError: string }).serializationError}`);
  if (!report.pageQuirks) throw new Error("The report has no page results (pageQuirks is null): the form could not read the probe page.");
  if (!report.pageQuirks.complete) warnings.push("The quirks page report was collected before all asynchronous checks finished.");

  const hostEvents = host.events ?? [];
  const onClicks = hostEvents.filter((e) => e.type === "OnClick");
  const dc = report.pageQuirks.timeline.find((t) => t.name === "DocumentComplete");
  // Lifecycle marks only: the timeline also records manual keyboard steps (keydown-enter, focus-*).
  const lifecycle = report.pageQuirks.timeline.filter((t) => !/^(keydown-|focus-)/.test(t.name)).map((t) => t.name).join(" > ");

  // ---- features from the 1C side ------------------------------------------------------------
  const hostFeatures: Record<string, FeatureResult> = {};
  for (const [id, r] of Object.entries(host.results ?? {})) {
    if (!known.has(id)) continue; // e.g. host.document, host.compatMode: recorded in evidence below
    const { arguments: args, results, ...rest } = r;
    hostFeatures[id] = { status: rest.status, ...(rest.evidence ? { evidence: rest.evidence } : {}), ...(args || results ? { details: { arguments: args, results } } : {}) };
  }
  if (hostFeatures["host.callPageFunction"]?.details) {
    const d = hostFeatures["host.callPageFunction"].details as { arguments?: Record<string, string>; results?: Record<string, string> };
    hostFeatures["host.callPageFunction"].evidence =
      `BSL→JS: ${Object.entries(d.arguments ?? {}).map(([k, v]) => `${k}→${v}`).join(", ")}. JS→BSL: ${Object.entries(d.results ?? {}).map(([k, v]) => `${k}→${v}`).join(", ")}`;
  }
  if (host.results?.["legacy.parentWindow"]) {
    const page = report.pageQuirks.results["legacy.parentWindow"];
    hostFeatures["legacy.parentWindow"] = {
      status: page?.status === "pass" || host.results["legacy.parentWindow"].status === "pass" ? "pass" : "fail",
      evidence: `${page?.evidence ?? ""}; ${host.results["legacy.parentWindow"].evidence ?? ""}`,
    };
  }

  hostFeatures["bridge.documentComplete"] = dc
    ? {
        status: "pass",
        evidence: `fired after DOMContentLoaded=${dc.afterDOMContentLoaded}, after load=${dc.afterLoad}; page timeline: ${lifecycle}`,
      }
    : { status: hostEvents.some((e) => e.type === "DocumentComplete") ? "pass" : "not-tested", evidence: "fired; page timeline mark missing" };

  for (const test of CLICK_TESTS) {
    const page = report.pageQuirks;
    const pageClicks = page.clicks.filter((c) => c.anchorId === test.anchorId && test.check({ trusted: c.isTrusted, detail: c.detail, targetId: c.targetId, viaEnter: c.viaEnter === true }));
    const hostHits = onClicks.filter((e) => e.anchorId === test.anchorId && test.check(hostFacts(e, page)));
    const otherHostHits = onClicks.filter((e) => e.anchorId === test.anchorId && !test.check(hostFacts(e, page)));
    if (hostHits.length) {
      const e = hostHits[0]!;
      hostFeatures[test.featureId] = {
        status: "pass",
        evidence: `${test.how} raised ПриНажатии; Anchor.id=${e.anchorId}, Element=${e.elementTag ?? "?"}#${e.elementId ?? ""}, Event.isTrusted=${e.eventIsTrusted}, Event.detail=${e.eventDetail}`,
      };
    } else if (pageClicks.length) {
      hostFeatures[test.featureId] = { status: "fail", evidence: `the page saw ${test.how} (${pageClicks.length}x) but ПриНажатии was not raised` };
    } else if (otherHostHits.length || report.pageQuirks.clicks.some((c) => c.anchorId === test.anchorId)) {
      warnings.push(`${test.featureId}: the click on #${test.anchorId} wasn't made as "${test.how}"; left not-tested.`);
    }
  }
  // Tab focus path (probe page v1 with focus-after-tab marks): does Tab ever land on a link?
  {
    const tabs = report.pageQuirks.timeline.filter((t) => t.name === "focus-after-tab");
    if (tabs.length) {
      const path = tabs.map((t) => t.active ?? "null").join(" > ");
      const links = ["probe-tab-plain", "probe-click-keyboard"];
      const reached = tabs.filter((t) => links.includes(t.active ?? ""));
      // Tab passed the links (landed on a control after them) without stopping on either.
      const passed = tabs.some((t) => t.active === "probe-focus-keyboard" || t.active === "probe-run-scripted" || t.active === "probe-host-input");
      if (reached.length)
        hostFeatures["html.focus.tabToLinks"] = { status: "pass", evidence: `Tab from the step-3 box: ${path}` };
      else if (passed)
        hostFeatures["html.focus.tabToLinks"] = {
          status: "fail",
          evidence: `Tab from the input before the links landed on ${path}: it skipped <a href> (no tabindex) and <a href tabindex="0">`,
        };
    }
    const k = hostFeatures["bridge.onClick.keyboard"];
    if (k?.status === "pass" && report.pageQuirks.timeline.some((t) => t.name === "focus-by-script" && t.active === "probe-click-keyboard"))
      k.evidence = `${k.evidence} (the link was focused with element.focus(); Enter then activated it)`;
  }
  // Enter/Space on a focused <button>: pair the k-th page click on the button with the k-th OnClick on it.
  {
    const keys = [...new Set(report.pageQuirks.timeline.filter((t) => t.name === "keydown-button").map((t) => (t as { key?: string }).key ?? "?"))];
    if (keys.length) {
      const pageClicks = report.pageQuirks.buttonClicks ?? [];
      const hostClicks = onClicks.filter((e) => e.elementId === "probe-click-button");
      const parts = keys.map((key) => {
        const idx = pageClicks.map((c, i) => (c.viaKey === key ? i : -1)).filter((i) => i >= 0);
        if (!idx.length) return { key, ok: false, text: `${key}: the page saw keydown but no click (the browser didn't activate the button)` };
        const reached = idx.filter((i) => i < hostClicks.length);
        const e = hostClicks[idx[0]!];
        return reached.length === idx.length
          ? { key, ok: true, text: `${key}: ПриНажатии raised (Element=${e?.elementTag ?? "?"}#${e?.elementId ?? ""}, Anchor undefined, Event.isTrusted=${e?.eventIsTrusted}, Event.detail=${e?.eventDetail})` }
          : { key, ok: false, text: `${key}: the page saw the click but ПриНажатии was not raised` };
      });
      hostFeatures["bridge.onClick.buttonKeyboard"] = { status: parts.every((p) => p.ok) ? "pass" : "fail", evidence: parts.map((p) => p.text).join("; ") };
    }
  }
  // Page listener order: pair the k-th OnClick on the plain anchor with the k-th page click on it.
  {
    const pageSeq = report.pageQuirks.clicks.filter((c) => c.anchorId === "probe-click-plain" && c.listenerSeq !== undefined);
    const hostMarks = onClicks.filter((e) => e.anchorId === "probe-click-plain" && "listenerMark" in e);
    const pairs = Math.min(pageSeq.length, hostMarks.length);
    if (pairs) {
      const before = Array.from({ length: pairs }, (_, k) => String(hostMarks[k]!["listenerMark"] ?? "") === String(pageSeq[k]!.listenerSeq));
      const evidence = `${pairs} click(s): ПриНажатии read data-probe-listener=${hostMarks.slice(0, pairs).map((e) => String(e["listenerMark"] ?? "null")).join(",")}; page click seq=${pageSeq.slice(0, pairs).map((c) => c.listenerSeq).join(",")}`;
      hostFeatures["bridge.onClick.listenerOrder"] = before.every(Boolean)
        ? { status: "pass", evidence: `page click listeners ran before ПриНажатии; ${evidence}` }
        : { status: "fail", evidence: `ПриНажатии read the anchor before page click listeners ran; ${evidence}` };
    }
  }
  const handled = report.pageQuirks.clicks.filter((c) => c.hashAfter !== undefined && onClicks.some((e) => e.anchorId === c.anchorId && e.standardProcessing === false));
  if (handled.length) {
    const navigated = handled.filter((c) => (c.hashAfter ?? "").startsWith("#probe-nav-"));
    hostFeatures["bridge.onClick.cancelNavigation"] = navigated.length
      ? { status: "fail", evidence: `navigation still happened for ${navigated.map((c) => c.anchorId).join(", ")}` }
      : { status: "pass", evidence: `СтандартнаяОбработка = Ложь kept location.hash unchanged for ${handled.map((c) => c.anchorId).join(", ")}` };
  }

  // ---- host behaviour ------------------------------------------------------------------------
  const sample = onClicks.find((e) => e.eventDataKeys);
  const href = onClicks.find((e) => e.href)?.href;
  const second = report.pageStandards;
  const markerSet = !hostEvents.some((e) => e.type === "setMarker-error");
  if (!markerSet) warnings.push("setMarker failed before the replacement, so whether page globals survive replacement wasn't measured.");
  // An unhandled link (СтандартнаяОбработка left as Истина) followed by ДокументСформирован without new HTML.
  const unhandled = onClicks.find((e) => e.standardProcessing === true && typeof e.href === "string" && e.href.includes("#"));
  let unhandledLinkNavigation: HostBehaviour["unhandledLinkNavigation"];
  if (unhandled) {
    const after = hostEvents.filter((e) => e.t >= unhandled.t && e.generation === unhandled.generation && e !== unhandled);
    const navigated = after.some((e) => e.type === "DocumentComplete-without-new-html" || e.type === "DocumentComplete");
    unhandledLinkNavigation = navigated ? "replaces-document" : "in-page";
  }
  const hostBehaviour: HostBehaviour = {
    ...(dc ? { documentComplete: dc.afterLoad ? "load" : "domcontentloaded" } : {}),
    ...(dc ? { documentCompleteTimeline: lifecycle } : {}),
    ...(second && markerSet ? { replace: second.meta.globalMarkerFromPreviousDocument ? "document-write" : "navigate" } : {}),
    ...(second && markerSet ? { windowNamePersists: second.meta.previousWindowName.startsWith("onecprobe:") } : {}),
    ...(unhandledLinkNavigation ? { unhandledLinkNavigation } : {}),
    defaultDoctype: report.pageQuirks.meta.doctype,
    onClickWithoutAnchor: onClicks.some((e) => !e.anchorId),
    ...(sample ? { onClickEventData: sample.eventDataKeys!.split(",").filter((k) => !k.startsWith("ТипЗнч")) } : {}),
    ...(href ? { hrefForm: scrubHref(href) } : {}),
    location: `${report.pageQuirks.meta.location.href} (origin ${report.pageQuirks.meta.location.origin})`,
  };

  // ---- profiles --------------------------------------------------------------------------
  const baseId = options.id ?? `${osSlug(host.platformType)}-${host.platform}-${host.client}`;
  const date = options.date ?? new Date().toISOString().slice(0, 10);
  const make = (page: PageReport, variant: "quirks" | "standards"): Profile => {
    const features: Record<string, FeatureResult> = {};
    for (const [id, r] of Object.entries(page.results)) {
      if (!known.has(id)) {
        warnings.push(`Unknown feature in page report: ${id}`);
        continue;
      }
      features[id] = r;
    }
    if (variant === "quirks" && second) {
      // The doctype check only runs in the standards variant.
      if (second.results["html.doctype.standards"]) features["html.doctype.standards"] = second.results["html.doctype.standards"];
    }
    if (features["storage.windowName"] && hostBehaviour.windowNamePersists !== undefined) {
      features["storage.windowName"] = {
        ...features["storage.windowName"],
        evidence: `read/write works; survives document replacement: ${hostBehaviour.windowNamePersists}`,
        scope: "read/write and lifetime across one replacement",
      };
    }
    Object.assign(features, hostFeatures);
    // Simulation hints the emulator understands.
    for (const id of ["storage.localStorage", "storage.sessionStorage"]) {
      const f = features[id];
      if (f?.status === "fail" && /SecurityError/.test(f.evidence ?? "")) f.simulate = { throw: "SecurityError", message: (f.evidence ?? "").replace(/^SecurityError:\s*/, "") };
    }
    if (features["html.input.date"]?.status === "degraded") features["html.input.date"].simulate = { downgradeInputType: "text" };
    if (features["legacy.attachEvent"]?.status === "fail") features["legacy.attachEvent"].simulate = { absent: true };

    const sorted = Object.fromEntries(Object.entries(features).sort(([a], [b]) => a.localeCompare(b)));
    const id = variant === "quirks" ? baseId : `${baseId}-standards`;
    return {
      $schema: "./schema.json",
      id,
      title: `${host.platformType}, platform ${host.platform}, ${host.client} client, generated HTML ${variant === "quirks" ? "without doctype (field adds HTML 4.0 Transitional → quirks)" : "with <!doctype html>"}`,
      catalogVersion: loadCatalog().version,
      target: {
        platform: host.platform,
        client: host.client,
        os: `${host.platformType}; ${host.osVersion}`,
        renderer: /V8WebKit/.test(page.meta.userAgent) ? "V8WebKit (bundled WebKit)" : "unknown",
        userAgent: page.meta.userAgent,
        compatibilityMode: host.compatibilityMode,
        source: "generated-string",
        doctype: page.meta.doctype,
        compatMode: page.meta.compatMode === "CSS1Compat" ? "CSS1Compat" : page.meta.compatMode === "BackCompat" ? "BackCompat" : "unknown",
        viewport: { width: page.meta.viewport.width, height: page.meta.viewport.height, devicePixelRatio: page.meta.viewport.devicePixelRatio },
        locale: host.locale,
      },
      provenance: {
        kind: "probe-run",
        date,
        probeVersion: report.probeVersion,
        notes: `Produced by onec-html probe import. Viewport is the HTML field size in the probe form, not a fixed property of the client.${
          Object.keys(hostFeatures).some((k) => k.startsWith("bridge.onClick.") && hostFeatures[k]!.status !== "not-tested") ? "" : " No click tests were recorded."
        }`,
      },
      features: sorted,
      host: hostBehaviour,
    } as Profile & { $schema: string };
  };

  const profiles = [make(report.pageQuirks, "quirks")];
  if (second) profiles.push(make(second, "standards"));
  else warnings.push("No standards-variant report; only the quirks profile was produced.");
  return { profiles, warnings };
}

/**
 * Keep what the existing profile measured outside the probe (e.g. host fields from onec-html verify):
 * host fields and features the new import doesn't produce, and the provenance-note sentences that
 * name a kept host field. Returns the merged profile and the names of what was kept.
 */
export function carryOver(previous: Profile, next: Profile): { profile: Profile; kept: string[] } {
  const kept: string[] = [];
  const host = { ...(next.host ?? {}) } as Record<string, unknown>;
  for (const [k, v] of Object.entries(previous.host ?? {}))
    if (host[k] === undefined && v !== undefined) {
      host[k] = v;
      kept.push(`host.${k}`);
    }
  const features = { ...next.features };
  for (const [id, f] of Object.entries(previous.features))
    if (!features[id] && f.status !== "not-tested") {
      features[id] = f;
      kept.push(id);
    }
  const sentences = (previous.provenance.notes ?? "").split(/(?<=\.)\s+/).filter((s) => kept.some((k) => s.includes(k)) && !(next.provenance.notes ?? "").includes(s));
  return {
    profile: {
      ...next,
      features: Object.fromEntries(Object.entries(features).sort(([a], [b]) => a.localeCompare(b))),
      host: host as Profile["host"],
      provenance: { ...next.provenance, notes: [next.provenance.notes, ...sentences].filter(Boolean).join(" ") },
    },
    kept,
  };
}

/**
 * Combine several imports of the same target (e.g. an automatic run and a manual click run).
 * A measured status beats not-tested; when two measurements disagree the later report wins and a
 * warning names the feature. Host behaviour fields merge the same way (later defined value wins).
 */
export function importProbeReports(reports: ProbeReport[], options: { id?: string; date?: string } = {}): ImportResult {
  if (!reports.length) throw new Error("No reports to import");
  const warnings: string[] = [];
  const byId = new Map<string, Profile>();
  const sources = new Map<string, number>();
  reports.forEach((report, index) => {
    const result = importProbeReport(report, options);
    warnings.push(...result.warnings.map((w) => (reports.length > 1 ? `report ${index + 1}: ${w}` : w)));
    for (const next of result.profiles) {
      const prev = byId.get(next.id);
      sources.set(next.id, (sources.get(next.id) ?? 0) + 1);
      if (!prev) {
        byId.set(next.id, next);
        continue;
      }
      const features = { ...prev.features };
      for (const [id, f] of Object.entries(next.features)) {
        const old = features[id];
        if (!old || old.status === "not-tested") features[id] = f;
        else if (f.status !== "not-tested") {
          if (f.status !== old.status) warnings.push(`${next.id}: ${id} was ${old.status} in an earlier report and ${f.status} in report ${index + 1}; keeping ${f.status}.`);
          features[id] = f;
        }
      }
      const host = { ...(prev.host ?? {}) } as Record<string, unknown>;
      for (const [k, v] of Object.entries(next.host ?? {})) if (v !== undefined) host[k] = v;
      byId.set(next.id, {
        ...next,
        features: Object.fromEntries(Object.entries(features).sort(([a], [b]) => a.localeCompare(b))),
        host: host as Profile["host"],
      });
    }
  });
  for (const [id, count] of sources) {
    const p = byId.get(id)!;
    if (count > 1) p.provenance = { ...p.provenance, notes: `${p.provenance.notes ?? ""} Merged from ${count} probe reports.`.trim() };
  }
  return { profiles: [...byId.values()], warnings };
}
