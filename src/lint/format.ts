// Human-readable report.
import { relative } from "node:path";
import type { LintReport } from "./index.js";

const rel = (file: string) => (file.startsWith("<") ? file : relative(process.cwd(), file) || file);

export function formatText(report: LintReport, options: { color?: boolean; maxLocations?: number } = {}): string {
  const c = options.color
    ? { red: (s: string) => `\x1b[31m${s}\x1b[0m`, yellow: (s: string) => `\x1b[33m${s}\x1b[0m`, dim: (s: string) => `\x1b[2m${s}\x1b[0m`, bold: (s: string) => `\x1b[1m${s}\x1b[0m` }
    : { red: (s: string) => s, yellow: (s: string) => s, dim: (s: string) => s, bold: (s: string) => s };
  const sev = (s: string) => (s === "error" ? c.red("error  ") : s === "warning" ? c.yellow("warning") : c.dim("info   "));
  const maxLoc = options.maxLocations ?? 5;
  const out: string[] = [];

  out.push(c.bold(`Profile: ${report.profile.id}`) + c.dim(` (${report.profile.provenance})`));
  for (const f of report.files) {
    const mode = f.documentMode ? `  document mode: ${f.documentMode === "no-quirks" ? "standards (CSS1Compat)" : f.documentMode === "quirks" ? "quirks (BackCompat)" : f.documentMode}` : "";
    out.push(c.dim(`File: ${rel(f.file)}${mode}`));
  }
  out.push("");

  for (const d of report.diagnostics) {
    out.push(`${sev(d.severity)} ${d.id}  ${rel(d.file)}:${d.line}:${d.column}`);
    out.push(`        ${d.message}`);
  }
  for (const f of report.findings) {
    out.push(`${sev(f.severity)} ${c.bold(f.featureId)}  [${f.status}]`);
    out.push(`        ${f.message}`);
    if (f.evidence) out.push(c.dim(`        evidence: ${f.evidence}`));
    for (const l of f.locations.slice(0, maxLoc)) {
      out.push(`        at ${rel(l.file)}:${l.line}:${l.column}${l.guard ? c.dim(` (guarded: ${l.guard})`) : ""}${l.text ? c.dim(`  ${l.text}`) : ""}`);
    }
    if (f.locations.length > maxLoc) out.push(c.dim(`        … ${f.locations.length - maxLoc} more`));
    if (f.fallback) out.push(`        fix: ${f.fallback}`);
    out.push("");
  }

  if (report.passing.length) out.push(c.dim(`Used and passing in this profile: ${report.passing.map((p) => p.featureId).join(", ")}`));
  const s = report.summary;
  out.push(`${s.errors} error(s), ${s.warnings} warning(s), ${s.infos} info.`);
  return out.join("\n");
}
