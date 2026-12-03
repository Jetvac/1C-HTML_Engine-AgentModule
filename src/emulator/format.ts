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
  const h = r.host as { generations: number; clicks: { total: number; delivered: number; handled: number }; assumptions: string[]; trace: Record<string, unknown>[] };
  out.push("", `Host (mock 1C): ${h.generations} document generation(s); clicks ${h.clicks.total} total, ${h.clicks.delivered} delivered to OnClick, ${h.clicks.handled} handled.`);
  for (const a of h.assumptions) out.push(dim(`  assumption: ${a}`));
  const bridge = h.trace.filter((e) => ["load-document", "replace-document", "DocumentComplete", "OnClick", "call", "set", "getElementById", "reaction-start", "focus"].includes(String(e.type)));
  for (const e of bridge) out.push(`  ${dim(`${String(e.t).padStart(5)}ms g${e.generation}`)} ${describe(e)}`);
  const p = r.performance;
  if (p) {
    const loads = p.loads.map((l) => `g${l.generation} DOMContentLoaded ${l.domContentLoadedMs ?? "?"} ms, load ${l.loadMs ?? "?"} ms`).join("; ");
    const slowest = [...p.calls].sort((a, b) => b.scriptMs + b.layoutMs - (a.scriptMs + a.layoutMs)).slice(0, 3);
    out.push("", `Performance (emulator timings, not 1C's): ${loads || "no loads"}; longest main-thread stall ${p.longestStallMs} ms.`);
    for (const c of slowest) out.push(dim(`  call ${c.name}: ${c.scriptMs} ms script + ${c.layoutMs} ms layout (g${c.generation})`));
  }
  if (r.console.length) {
    out.push("", "Console:");
    for (const c of r.console) out.push(`  [${c.type}] ${c.text}`);
  }
  if (r.screenshot) out.push("", `Screenshot: ${r.screenshot}`);
  out.push("", `${r.summary.errors} error(s), ${r.summary.warnings} warning(s), ${r.summary.infos} info. Results are simulated; confirm in real 1C.`);
  return out.join("\n");
}

export function describe(e: Record<string, unknown>): string {
  switch (e.type) {
    case "OnClick":
      return `OnClick action=${e.action ?? "-"} href=${e.href ?? "-"} СтандартнаяОбработка=${e.standardProcessing ? "Истина" : "Ложь"}`;
    case "call": {
      const args = JSON.stringify(e.args);
      return `call ${e.name}(${args.length > 120 ? args.slice(0, 117) + "..." : args}) -> ${e.outcome}${e.outcome === "ok" ? ` ${JSON.stringify(e.value)}` : e.message ? `: ${e.message}` : ""}`;
    }
    case "set":
      return `set #${e.id}.${e.property} -> ${e.outcome}`;
    case "getElementById":
      return `getElementById(${e.id}) -> ${e.outcome}`;
    case "stall":
      return `main thread busy ${e.ms} ms during ${e.during}`;
    case "replace-document":
      return "replace document";
    case "reaction-start":
      return `reaction ${e.label}`;
    case "focus": {
      const el = e.element as { tag: string; id: string | null } | null;
      return `focus ${el ? `${el.tag}${el.id ? "#" + el.id : ""}` : "(none)"}`;
    }
    default:
      return String(e.type);
  }
}
