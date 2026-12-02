// Human-readable run report.
import type { RunReport } from "./index.js";

export function formatRunText(r: RunReport, options: { color?: boolean } = {}): string {
  const paint = (code: number) => (s: string) => (options.color ? `\x1b[${code}m${s}\x1b[0m` : s);
  const red = paint(31), yellow = paint(33), dim = paint(2), bold = paint(1);
  const sev = (s: string) => (s === "error" ? red("error  ") : s === "warning" ? yellow("warning") : dim("info   "));
  const d = r.document;
  const out: string[] = [];

  out.push(bold(`Run (SIMULATED) — profile ${r.profile.id}`) + dim(` (${r.profile.provenance})`));
  out.push(dim(`Browser: ${r.browser.engine} ${r.browser.version}; load: ${r.load.mode} ${r.load.url}`));
  out.push(
    dim(`Simulation: ${r.simulation.enabled ? r.simulation.applied.map((a) => a.featureId).join(", ") || "none" : "OFF (--raw)"}`),
  );
  out.push(
    `Document: ${d.compatMode}, doctype ${d.doctype}, viewport ${d.viewport.innerWidth}x${d.viewport.innerHeight}, content ${d.content.scrollWidth}x${d.content.scrollHeight}, scrolling element ${d.scrollingElement ?? "none"}`,
  );
  out.push("");
  for (const i of r.issues) out.push(`${sev(i.severity)} ${i.id}  ${i.message}`);
  if (r.lint) {
    const l = r.lint.summary;
    out.push(`Lint: ${l.errors} error(s), ${l.warnings} warning(s), ${l.infos} info. Run "onec-html lint" for details.`);
    for (const f of r.lint.findings.filter((f) => f.severity !== "info")) out.push(`  ${sev(f.severity)} ${f.featureId} [${f.status}]`);
  }
  if (r.console.length) {
    out.push("", "Console:");
    for (const c of r.console) out.push(`  [${c.type}] ${c.text}`);
  }
  if (r.screenshot) out.push("", `Screenshot: ${r.screenshot}`);
  out.push("", `${r.summary.errors} error(s), ${r.summary.warnings} warning(s), ${r.summary.infos} info. Results are simulated; confirm in real 1C.`);
  return out.join("\n");
}
