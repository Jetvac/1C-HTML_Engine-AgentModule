// Linter entry point: runs the detectors and judges each feature against a profile.
import { extname } from "node:path";
import { loadCatalog, statusOf, type Catalog, type Feature, type Profile, type Status } from "../data.js";
import { analyzeCss, cssDetectors } from "./css.js";
import { analyzeHtml, type HtmlDetectors } from "./html.js";
import { analyzeJs, jsDetectors } from "./js.js";
import { DEFAULT_PLACEHOLDER, fillPlaceholders } from "./placeholders.js";
import type { Diagnostic, DetectorEntry, Guard, Occurrence, Severity, Sink } from "./types.js";

export type { Diagnostic, Occurrence, Severity } from "./types.js";

export interface LintInput {
  /** File name used in reports; "<stdin>" for piped input. */
  file: string;
  text: string;
  /** Overrides detection by file extension. */
  kind?: "html" | "css" | "js";
}

export interface Location {
  file: string;
  line: number;
  column: number;
  guard?: Exclude<Guard, undefined>;
  text?: string;
}

export interface Finding {
  featureId: string;
  title: string;
  area: string;
  status: Status;
  severity: Severity;
  message: string;
  fallback?: string;
  evidence?: string;
  scope?: string;
  notes?: string;
  locations: Location[];
}

export interface FileInfo {
  file: string;
  kind: "html" | "css" | "js";
  /** HTML only: quirks (BackCompat) / limited-quirks / no-quirks (CSS1Compat). */
  documentMode?: string;
  doctype?: string;
  linked?: string[];
  /** Template placeholders read as 0 for analysis. */
  placeholders?: { count: number; names: string[] };
}

export interface LintReport {
  tool: { name: "onec-html"; catalogVersion: number };
  profile: { id: string; title: string; provenance: string };
  files: FileInfo[];
  summary: { errors: number; warnings: number; infos: number };
  findings: Finding[];
  diagnostics: Diagnostic[];
  /** Features the page uses that the profile records as pass. */
  passing: { featureId: string; scope?: string; count: number }[];
}

const SEVERITY_RANK: Record<Severity, number> = { error: 2, warning: 1, info: 0 };

/**
 * Severity of one use of a feature.
 * - fail / blocked-by-host → error; degraded / not-tested → warning;
 * - not-tested but documented by 1C → info (verify in a real client);
 * - js-syntax that isn't pass → error (a parse error kills the whole script, it can't be guarded);
 * - a guarded use (inside try { } or a feature check such as `else if (window.attachEvent)`) is info:
 *   when the feature is missing that path just doesn't run. For features whose access itself throws
 *   (profile simulate.throw), only try { } counts: a typeof/if check would still throw.
 */
export function severityOf(feature: Feature, status: Status, guard: Guard, throws: boolean): Severity | undefined {
  if (status === "pass") return undefined;
  if (feature.area === "js-syntax") return "error";
  if (status === "not-tested" && feature.documented) return "info";
  const effective = throws && guard === "check" ? undefined : guard;
  if (effective) return "info";
  return status === "fail" || status === "blocked-by-host" ? "error" : "warning";
}

function messageFor(feature: Feature, status: Status, guardedAll: boolean): string {
  const what =
    status === "fail" ? "does not work in this profile."
    : status === "blocked-by-host" ? "blocked by the host in this profile."
    : status === "degraded" ? "degraded in this profile; use the fallback."
    : feature.area === "js-syntax" ? "not tested in this profile. One unsupported construct makes the whole <script> fail to load."
    : feature.documented ? "documented by 1C but not measured in this profile; verify it in a real client."
    : "not tested in this profile; treat it as unsupported unless you ship a fallback.";
  const guarded = guardedAll ? " All uses are guarded; make sure the fallback path works." : "";
  return `${feature.title}: ${what}${guarded}`;
}

export class Linter {
  readonly catalog: Catalog;
  readonly profile: Profile;
  private readonly features = new Map<string, Feature>();
  private readonly detectors: HtmlDetectors;

  /** Template placeholder pattern, or false to analyse the text as is. */
  readonly placeholders: RegExp | false;

  constructor(profile: Profile, catalog: Catalog = loadCatalog(), options: { placeholders?: RegExp | false } = {}) {
    this.catalog = catalog;
    this.profile = profile;
    this.placeholders = options.placeholders ?? DEFAULT_PLACEHOLDER;
    const entries: DetectorEntry[] = [];
    for (const feature of catalog.features) {
      this.features.set(feature.id, feature);
      for (const detector of feature.detect) if (detector.type !== "manual") entries.push({ feature, detector });
    }
    const pick = (type: string) => entries.filter((e) => e.detector.type === type);
    this.detectors = {
      doctype: pick("html-doctype"),
      element: pick("html-element") as HtmlDetectors["element"],
      attr: pick("html-attr") as HtmlDetectors["attr"],
      css: cssDetectors(entries),
      js: jsDetectors(entries),
    };
  }

  lint(inputs: LintInput[]): LintReport {
    const occurrences: Occurrence[] = [];
    const diagnostics: Diagnostic[] = [];
    const sink: Sink = { occurrence: (o) => occurrences.push(o), diagnostic: (d) => diagnostics.push(d) };
    const files: FileInfo[] = [];

    for (const input of inputs) {
      const kind = input.kind ?? kindOf(input.file);
      const base = { file: input.file, line: 1, column: 1 };
      const filled = fillPlaceholders(input.text, this.placeholders);
      const text = filled.text;
      const placeholders = filled.count ? { placeholders: { count: filled.count, names: filled.names } } : {};
      if (filled.count)
        diagnostics.push({
          id: "lint.templatePlaceholders",
          severity: "info",
          message: `${filled.count} template placeholder(s) (${filled.names.slice(0, 8).join(", ")}${filled.names.length > 8 ? ", …" : ""}) were read as 0 for analysis.`,
          file: input.file,
          line: 1,
          column: 1,
        });
      if (kind === "html") {
        const r = analyzeHtml(text, input.file, this.detectors, sink);
        const asUrl = this.profile.host?.stringWithoutHtmlTag;
        if (text.trim() && !/<html/i.test(text) && asUrl !== "shown")
          diagnostics.push({
            id: "lint.noHtmlTag",
            severity: asUrl === "loads-as-url" ? "error" : "warning",
            message:
              `The page has no <html tag. Assigned to the field as it is, 1C loads the string as a URL and shows a "couldn't resolve host" page` +
              `${asUrl ? " (measured in this profile)" : " (measured in 8.3.27; not measured in this profile)"}. Wrap it in <html>…</html>; a doctype, <head> or <body> alone is not enough. ` +
              "Ignore this for a fragment that BSL inserts into a full page.",
            file: input.file,
            line: 1,
            column: 1,
          });
        files.push({ file: input.file, kind, documentMode: r.documentMode, doctype: r.doctype, linked: r.linked, ...placeholders });
      } else if (kind === "css") {
        analyzeCss(text, base, this.detectors.css, sink);
        files.push({ file: input.file, kind, ...placeholders });
      } else {
        analyzeJs(text, base, this.detectors.js, sink, { module: /\.mjs$/i.test(input.file) });
        files.push({ file: input.file, kind, ...placeholders });
      }
    }

    return this.judge(dedupe(occurrences), diagnostics, files);
  }

  private judge(occurrences: Occurrence[], diagnostics: Diagnostic[], files: FileInfo[]): LintReport {
    const byFeature = new Map<string, Occurrence[]>();
    for (const o of occurrences) byFeature.set(o.featureId, [...(byFeature.get(o.featureId) ?? []), o]);

    const findings: Finding[] = [];
    const passing: LintReport["passing"] = [];

    for (const [featureId, uses] of byFeature) {
      const feature = this.features.get(featureId)!;
      const result = statusOf(this.profile, featureId);
      if (result.status === "pass") {
        passing.push({ featureId, scope: result.scope, count: uses.length });
        continue;
      }
      const throws = Boolean(result.simulate && "throw" in result.simulate);
      let worst: Severity = "info";
      for (const use of uses) {
        const sev = severityOf(feature, result.status, use.guard, throws)!;
        if (SEVERITY_RANK[sev] > SEVERITY_RANK[worst]) worst = sev;
      }
      const guardedAll = feature.area !== "js-syntax" && uses.every((u) => u.guard === "try" || (u.guard === "check" && !throws));
      findings.push({
        featureId,
        title: feature.title,
        area: feature.area,
        status: result.status,
        severity: worst,
        message: messageFor(feature, result.status, guardedAll),
        fallback: feature.fallback,
        evidence: result.evidence,
        scope: result.scope,
        notes: feature.notes,
        locations: uses.map((u) => ({ file: u.file, line: u.line, column: u.column, ...(u.guard ? { guard: u.guard } : {}), text: u.text })),
      });
    }

    findings.sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || a.featureId.localeCompare(b.featureId));
    passing.sort((a, b) => a.featureId.localeCompare(b.featureId));

    const all = [...findings.map((f) => f.severity), ...diagnostics.map((d) => d.severity)];
    return {
      tool: { name: "onec-html", catalogVersion: this.catalog.version },
      profile: { id: this.profile.id, title: this.profile.title, provenance: this.profile.provenance.kind },
      files,
      summary: {
        errors: all.filter((s) => s === "error").length,
        warnings: all.filter((s) => s === "warning").length,
        infos: all.filter((s) => s === "info").length,
      },
      findings,
      diagnostics,
      passing,
    };
  }
}

export function kindOf(file: string): "html" | "css" | "js" {
  const ext = extname(file).toLowerCase();
  if (ext === ".css") return "css";
  if (ext === ".js" || ext === ".mjs" || ext === ".cjs") return "js";
  return "html";
}

/** Several detectors of one feature can hit the same node (e.g. js-global and js-member for window.fetch). */
function dedupe(list: Occurrence[]): Occurrence[] {
  const seen = new Set<string>();
  return list.filter((o) => {
    const key = `${o.featureId}|${o.file}|${o.line}|${o.column}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
