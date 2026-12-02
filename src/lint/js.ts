// JS detectors: js-global, js-member, js-call, js-syntax.
import { parse, type Node } from "acorn";
import { fullAncestor } from "acorn-walk";
import type { Detector } from "../data.js";
import { excerpt, shift, type DetectorEntry, type Guard, type Position, type Sink } from "./types.js";

type AnyNode = Node & Record<string, any>;

/** One alternative of a js-syntax selector: `Type[attr=value]` or `Type[attr!=value]`. */
interface SyntaxMatcher {
  types: string[];
  attr?: { name: string; negate: boolean; value: string };
}

const FUNCTION_TYPES = ["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"];

export function compileSyntaxSelector(selector: string): SyntaxMatcher[] {
  return selector.split("|").map((part) => {
    const m = /^([A-Za-z]+)(?:\[([A-Za-z]+)(!?=)([^\]]*)\])?$/.exec(part.trim());
    if (!m) throw new Error(`Bad js-syntax selector: ${part}`);
    const [, type, name, op, value] = m;
    return {
      types: type === "Function" ? FUNCTION_TYPES : [type!],
      attr: name ? { name, negate: op === "!=", value: value! } : undefined,
    };
  });
}

function matchesSyntax(node: AnyNode, matchers: SyntaxMatcher[]): boolean {
  return matchers.some((m) => {
    if (!m.types.includes(node.type)) return false;
    if (!m.attr) return true;
    const actual = String(node[m.attr.name]);
    return m.attr.negate ? actual !== m.attr.value : actual === m.attr.value;
  });
}

interface JsDetectors {
  global: DetectorEntry<Detector & { name: string }>[];
  member: DetectorEntry<Detector & { name: string; object?: string }>[];
  call: DetectorEntry<Detector & { name: string; object?: string }>[];
  syntax: (DetectorEntry<Detector & { node: string }> & { matchers: SyntaxMatcher[] })[];
}

export function jsDetectors(entries: DetectorEntry[]): JsDetectors {
  const pick = <T>(type: string) => entries.filter((e) => e.detector.type === type) as unknown as DetectorEntry<T & Detector>[];
  return {
    global: pick("js-global"),
    member: pick("js-member"),
    call: pick("js-call"),
    syntax: pick<{ node: string }>("js-syntax").map((e) => ({ ...e, matchers: compileSyntaxSelector(e.detector.node) })),
  };
}

const GLOBAL_OBJECTS = new Set(["window", "self", "globalThis"]);

const propertyName = (member: AnyNode): string | undefined => {
  if (!member.computed && member.property.type === "Identifier") return member.property.name;
  if (member.computed && member.property.type === "Literal" && typeof member.property.value === "string") return member.property.value;
  return undefined;
};

/** Is this Identifier a reference to a variable (not a property name or object key)? */
function isReference(node: AnyNode, parent: AnyNode | undefined): boolean {
  if (!parent) return true;
  if (parent.type === "MemberExpression" && parent.property === node && !parent.computed) return false;
  if ((parent.type === "Property" || parent.type === "MethodDefinition" || parent.type === "PropertyDefinition") && parent.key === node && !parent.computed && !parent.shorthand)
    return false;
  if (parent.type === "LabeledStatement" || parent.type === "BreakStatement" || parent.type === "ContinueStatement") return false;
  return true;
}

/**
 * "try": inside a try block. "check": inside a feature check that mentions `name`
 * (typeof x, if (x) {...}, x && x.y, x ? a : b, "x" in obj). Otherwise undefined.
 */
function guardOf(node: AnyNode, ancestors: AnyNode[], name: string, code: string): Guard {
  const mentions = (n: AnyNode) => code.slice(n.start, n.end).includes(name);
  let check = false;
  for (let i = ancestors.length - 2; i >= 0; i--) {
    const a = ancestors[i]!;
    const child = ancestors[i + 1]!;
    if (a.type === "TryStatement" && child === a.block) return "try";
    if (check) continue; // keep looking for an enclosing try, which is the stronger guard
    if (a.type === "UnaryExpression" && a.operator === "typeof") check = true;
    else if ((a.type === "IfStatement" || a.type === "ConditionalExpression") && (child === a.test || mentions(a.test))) check = true;
    else if (a.type === "LogicalExpression" && a.operator === "&&" && (child === a.left || mentions(a.left))) check = true;
    else if (a.type === "LogicalExpression" && a.operator === "||" && child === a.left) check = true;
    else if (a.type === "BinaryExpression" && a.operator === "in" && child === a.right) check = true;
    // A function declaration may be called from anywhere; checks around it don't guard its body.
    if (a.type === "FunctionDeclaration") break;
  }
  return check ? "check" : undefined;
}

export interface JsOptions {
  module?: boolean;
  /** Event-handler attribute body: parsed as a function body. */
  handler?: boolean;
}

export function analyzeJs(code: string, base: Position, detectors: JsDetectors, sink: Sink, options: JsOptions = {}): void {
  const wrapperPrefix = "(function(event){";
  const source = options.handler ? `${wrapperPrefix}${code}\n})` : code;
  let ast: AnyNode;
  try {
    ast = parse(source, { ecmaVersion: "latest", sourceType: options.module ? "module" : "script", locations: true, allowHashBang: true }) as AnyNode;
  } catch (err) {
    const e = err as { loc?: { line: number; column: number }; message: string };
    const loc = e.loc ?? { line: 1, column: 0 };
    const column = loc.line === 1 && options.handler ? Math.max(1, loc.column + 1 - wrapperPrefix.length) : loc.column + 1;
    sink.diagnostic({
      id: "lint.jsParseError",
      severity: "error",
      message: `Script does not parse even as modern JavaScript, so the whole script will fail: ${e.message.replace(/\s*\(\d+:\d+\)$/, "")}`,
      file: base.file,
      ...shift(base, loc.line, column),
    });
    return;
  }

  const report = (featureId: string, node: AnyNode, guard: Guard) => {
    const start = (node.loc?.start ?? { line: 1, column: 0 }) as { line: number; column: number };
    const column = start.line === 1 && options.handler ? Math.max(1, start.column + 1 - wrapperPrefix.length) : start.column + 1;
    sink.occurrence({ featureId, file: base.file, ...shift(base, start.line, column), origin: "js", guard, text: excerpt(source.slice(node.start, node.end)) });
  };

  fullAncestor(ast, (n, _state, rawAncestors) => {
    const node = n as AnyNode;
    const ancestors = rawAncestors as AnyNode[];
    const parent = ancestors[ancestors.length - 2];

    for (const d of detectors.syntax) {
      // Syntax errors can't be caught at runtime, so js-syntax is never "guarded".
      if (matchesSyntax(node, d.matchers)) report(d.feature.id, node, undefined);
    }

    if (node.type === "Identifier" && isReference(node, parent)) {
      for (const d of detectors.global) {
        if (node.name === d.detector.name) report(d.feature.id, node, guardOf(node, ancestors, node.name, source));
      }
    }

    if (node.type === "MemberExpression") {
      const name = propertyName(node);
      if (name === undefined) return;
      const objectName = node.object.type === "Identifier" ? (node.object.name as string) : undefined;
      for (const d of detectors.global) {
        if (name === d.detector.name && objectName && GLOBAL_OBJECTS.has(objectName)) report(d.feature.id, node, guardOf(node, ancestors, name, source));
      }
      // `obj.attachEvent = ...` defines a property on the page's own object; it doesn't use the API.
      // Writes still count when the detector names a host object (document.cookie = ...).
      const isWrite = parent?.type === "AssignmentExpression" && parent.left === node;
      for (const d of detectors.member) {
        if (name !== d.detector.name) continue;
        if (d.detector.object && d.detector.object !== objectName) continue;
        if (isWrite && !d.detector.object) continue;
        report(d.feature.id, node, guardOf(node, ancestors, name, source));
      }
    }

    if (node.type === "CallExpression" && node.callee.type === "MemberExpression") {
      const name = propertyName(node.callee);
      const objectName = node.callee.object.type === "Identifier" ? (node.callee.object.name as string) : undefined;
      for (const d of detectors.call) {
        if (name !== d.detector.name) continue;
        if (d.detector.object && d.detector.object !== objectName) continue;
        if (!d.detector.object && node.arguments.length > 0) continue; // x.click() vs jQuery-style x.click(handler)
        report(d.feature.id, node, guardOf(node, ancestors, name, source));
      }
    }
  });
}
