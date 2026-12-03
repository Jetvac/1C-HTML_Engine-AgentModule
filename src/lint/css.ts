// CSS detectors: css-property, css-value, css-value-contains, css-atrule.
import postcss, { type Declaration, type Root } from "postcss";
import type { Detector } from "../data.js";
import { excerpt, shift, type DetectorEntry, type Guard, type Position, type Sink } from "./types.js";

interface CssDetectors {
  property: DetectorEntry<Detector & { name: string; context?: string }>[];
  value: DetectorEntry<Detector & { property: string; value: string; selectorMatches?: string; unlessSiblingMatches?: string; requireSiblingMatches?: string }>[];
  contains: DetectorEntry<Detector & { value: string }>[];
  atrule: DetectorEntry<Detector & { name: string; contains?: string }>[];
}

export function cssDetectors(entries: DetectorEntry[]): CssDetectors {
  const pick = <T>(type: string) => entries.filter((e) => e.detector.type === type) as unknown as DetectorEntry<T & Detector>[];
  return {
    property: pick("css-property"),
    value: pick("css-value"),
    contains: pick("css-value-contains"),
    atrule: pick("css-atrule"),
  };
}

const normValue = (v: string) => v.replace(/!important\s*$/i, "").trim().toLowerCase();

/** Values of `display` declared in the same rule (used for flex/grid context). */
function displaysInRule(decl: Declaration): string[] {
  const parent = decl.parent;
  if (!parent || !("nodes" in parent) || !parent.nodes) return [];
  return parent.nodes
    .filter((n): n is Declaration => n.type === "decl" && n.prop.toLowerCase() === "display")
    .map((n) => normValue(n.value));
}

/**
 * Does another rule in the same block (the stylesheet root or the enclosing @media) whose selector
 * matches `selector` set `property: value` too? Used to tell "cells only" from "whole table" reflows.
 */
function siblingSetsSameValue(decl: Declaration, selector: RegExp, property: string, value: string): boolean {
  const rule = decl.parent;
  const block = rule?.parent as { nodes?: unknown[] } | undefined;
  if (!block?.nodes) return false;
  return block.nodes.some((n) => {
    const r = n as { type?: string; selector?: string; nodes?: unknown[] };
    if (r.type !== "rule" || !r.selector || !selector.test(r.selector)) return false;
    return (r.nodes ?? []).some((d) => {
      const x = d as { type?: string; prop?: string; value?: string };
      return x.type === "decl" && x.prop?.toLowerCase() === property && normValue(x.value ?? "") === value;
    });
  });
}

function selectorOf(decl: Declaration, fallback: string): string {
  const parent = decl.parent;
  return parent && parent.type === "rule" ? (parent as unknown as { selector: string }).selector : fallback;
}

/**
 * Analyze a stylesheet or a style attribute body.
 * @param inlineSelector for style="" attributes: the element's tag name, used by selectorMatches.
 */
export function analyzeCss(source: string, base: Position, detectors: CssDetectors, sink: Sink, inlineSelector?: string): void {
  let root: Root;
  try {
    root = postcss.parse(inlineSelector !== undefined ? `${inlineSelector}{${source}}` : source);
  } catch (err) {
    const e = err as { line?: number; column?: number; reason?: string; message: string };
    const at = shift(base, e.line ?? 1, e.column ?? 1);
    sink.diagnostic({ id: "lint.cssParseError", severity: "warning", message: `CSS does not parse: ${e.reason ?? e.message}`, file: base.file, ...at });
    return;
  }

  const locate = (node: { source?: { start?: { line: number; column: number } } }) => {
    if (inlineSelector !== undefined) return { line: base.line, column: base.column };
    const start = node.source?.start ?? { line: 1, column: 1 };
    return shift(base, start.line, start.column);
  };

  root.walkDecls((decl) => {
    const prop = decl.prop.toLowerCase();
    const value = normValue(decl.value);
    const hit = (feature: DetectorEntry["feature"]) =>
      sink.occurrence({ featureId: feature.id, file: base.file, ...locate(decl), origin: "css", guard: supportsGuard(decl), text: excerpt(`${decl.prop}: ${decl.value}`) });

    for (const { feature, detector } of detectors.property) {
      if (prop !== detector.name) continue;
      if (detector.context === "flex") {
        const displays = displaysInRule(decl);
        // gap next to display:grid is grid gap; with no display in the rule we can't tell, so report it.
        if (displays.length && !displays.some((d) => d.includes("flex"))) continue;
      }
      hit(feature);
    }
    for (const { feature, detector } of detectors.value) {
      if (prop !== detector.property || value !== detector.value) continue;
      if (detector.selectorMatches && !new RegExp(detector.selectorMatches, "i").test(selectorOf(decl, inlineSelector ?? ""))) continue;
      if (detector.unlessSiblingMatches && siblingSetsSameValue(decl, new RegExp(detector.unlessSiblingMatches, "i"), detector.property, detector.value)) continue;
      if (detector.requireSiblingMatches && !siblingSetsSameValue(decl, new RegExp(detector.requireSiblingMatches, "i"), detector.property, detector.value)) continue;
      hit(feature);
    }
    for (const { feature, detector } of detectors.contains) {
      if (value.includes(detector.value.toLowerCase())) hit(feature);
    }
  });

  root.walkAtRules((rule) => {
    const name = rule.name.toLowerCase();
    for (const { feature, detector } of detectors.atrule) {
      if (name !== detector.name) continue;
      if (detector.contains && !rule.params.toLowerCase().includes(detector.contains)) continue;
      sink.occurrence({ featureId: feature.id, file: base.file, ...locate(rule), origin: "css", guard: supportsGuard(rule), text: excerpt(`@${rule.name} ${rule.params}`) });
    }
  });
}

/** Inside an @supports block counts as a feature check. */
function supportsGuard(node: { parent?: unknown }): Guard {
  for (let p = node.parent as { type?: string; name?: string; parent?: unknown } | undefined; p; p = p.parent as typeof p) {
    if (p.type === "atrule" && p.name?.toLowerCase() === "supports") return "check";
  }
  return undefined;
}
