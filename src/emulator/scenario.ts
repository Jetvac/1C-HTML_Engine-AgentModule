// Scenario format for the mock 1C host: what the "user" does and how the "BSL handler" reacts.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { DataSource } from "./testdata.js";

/** How the mock host behaves. Everything here is an assumption about the real host unless a profile measured it. */
export interface HostConfig {
  /**
   * When ДокументСформирован (DocumentComplete) fires. Its real order relative to page scripts is not measured;
   * test the orders your page must survive. "none" never fires it.
   */
  documentComplete: "load" | "domcontentloaded" | "none";
  /** Extra delay before DocumentComplete, ms. */
  documentCompleteDelayMs: number;
  /**
   * Actions (data-action values) the BSL OnClick handler recognises; it sets СтандартнаяОбработка = Ложь for them,
   * so their navigation is cancelled. "*" = any anchor with data-action.
   */
  handledActions: string[] | "*";
  /** Whether scripted clicks (element.click(), dispatchEvent) reach OnClick when the profile hasn't measured it. */
  scriptClicks: "deliver" | "drop";
  /** Keyboard activation and clicks on elements nested in the anchor, when not measured: deliver them, or drop them. */
  unprovenClicks: "deliver" | "drop";
  /**
   * How a document replacement happens. "navigate": a fresh document and window (page globals are gone).
   * "document-write": document.open/write into the same window (globals survive). Which one matches 1C is not measured.
   */
  replace: "navigate" | "document-write";
  /**
   * Extra attributes to read from the clicked anchor (or element) when the click happens, e.g. data-value.
   * They appear in the trace and as "$attr.<name>" in onClick reaction steps. data-action and data-payload are always read.
   */
  captureAttributes: string[];
  /**
   * What the field does with an assigned string that contains no "<html". "loads-as-url": it navigates to the
   * string as a URL and shows an error page (measured in 8.3.27). "shown": it renders it as HTML.
   */
  stringWithoutHtmlTag: "shown" | "loads-as-url";
  /** Assigning the string the field already has. "no-reload": nothing happens, no DocumentComplete (measured in 8.3.27). */
  sameHtml: "reload" | "no-reload";
  /**
   * When a replacement made inside a handler (an onClick / onDocumentComplete reaction) loads. "after-handler": once
   * the handler returns, so later steps of the same reaction still reach the old document (measured in 8.3.27).
   * "immediate": before the next step. Top-level steps always wait for the new document.
   */
  replaceTiming: "immediate" | "after-handler";
}

export const DEFAULT_HOST_CONFIG: HostConfig = {
  documentComplete: "load",
  documentCompleteDelayMs: 0,
  handledActions: "*",
  scriptClicks: "drop",
  unprovenClicks: "deliver",
  replace: "navigate",
  captureAttributes: [],
  // Measured in 8.3.27 (the profile sets them); unmeasured profiles keep the permissive behaviour.
  stringWithoutHtmlTag: "shown",
  sameHtml: "reload",
  replaceTiming: "immediate",
};

/**
 * One step. Exactly one action key per object.
 * User actions (Playwright input, trusted events): click, press, type, fill, focus, scroll.
 * Page-script actions (untrusted events): scriptClick, dispatchClick.
 * Host (BSL) actions: call, getElementById, setInnerHTML, setValue, setClassName, setStyleDisplay, replaceDocument.
 * Utility: wait, snapshot, screenshot, resize.
 * Add "as": "name" to keep the step's result (a call's return value, a node snapshot); later steps and
 * reactions use it as the string "$name". Initial values come from the scenario's "vars".
 * Add "async": true to a top-level step to go on without waiting for the host reactions it triggers
 * (the user acts while the "server" is still busy).
 */
export type Step = StepAction & { async?: boolean; as?: string };

export type StepAction =
  | { click: string }
  | { press: string; on?: string }
  | { keyDown: string; on?: string }
  | { keyUp: string }
  /** into: "" or omitted types into the focused element, keeping its caret. */
  | { type: string; into?: string }
  | { fill: string; into: string }
  | { scroll: string; top?: number; left?: number }
  | { focus: string }
  | { scriptClick: string }
  | { dispatchClick: string }
  | { call: string; args?: unknown[] }
  | { getElementById: string }
  | { setInnerHTML: { id: string; html: string } }
  | { setValue: { id: string; value: string } }
  | { setClassName: { id: string; value: string } }
  | { setStyleDisplay: { id: string; value: string } }
  | { replaceDocument: { html?: string; file?: string } }
  | { wait: number }
  | { snapshot: string }
  | { screenshot: string }
  | { resize: string | { width: number; height?: number } };

export const STEP_KINDS = [
  "click", "press", "keyDown", "keyUp", "type", "fill", "focus", "scroll", "scriptClick", "dispatchClick",
  "call", "getElementById", "setInnerHTML", "setValue", "setClassName", "setStyleDisplay", "replaceDocument",
  "wait", "snapshot", "screenshot", "resize",
] as const;
export type StepKind = (typeof STEP_KINDS)[number];

/** A simulated BSL handler: steps run after a delay (server round trip). */
export interface Reaction {
  delayMs?: number;
  steps: Step[];
}

export interface Scenario {
  host?: Partial<HostConfig>;
  /** Run when DocumentComplete fires (each document generation). */
  onDocumentComplete?: Reaction;
  /**
   * Run when OnClick delivers a handled action. Key: data-action value, or "*" for any.
   * In reaction steps the strings "$action", "$payload" and "$href" are replaced with the event's values.
   */
  onClick?: Record<string, Reaction>;
  /** Initial values for "$name" references; steps with "as" overwrite them. */
  vars?: Record<string, unknown>;
  /** Test data sources: a JSON file, a module exporting (count) => data, or an inline value. See testdata.ts. */
  data?: Record<string, DataSource>;
  /** What the user does after the first document is ready. */
  steps?: Step[];
}

export function stepKind(step: Step): StepKind {
  const keys = Object.keys(step).filter((k) => (STEP_KINDS as readonly string[]).includes(k));
  if (keys.length !== 1) throw new Error(`Each step needs exactly one action (${STEP_KINDS.join(", ")}); got ${JSON.stringify(step)}`);
  return keys[0] as StepKind;
}

function checkSteps(steps: unknown, where: string): void {
  if (!Array.isArray(steps)) throw new Error(`${where}: steps must be an array`);
  steps.forEach((s, i) => {
    if (!s || typeof s !== "object") throw new Error(`${where}[${i}]: step must be an object`);
    try {
      stepKind(s as Step);
    } catch (e) {
      throw new Error(`${where}[${i}]: ${(e as Error).message}`);
    }
  });
}

/** Validate a parsed scenario and resolve file paths relative to `baseDir`. */
export function normalizeScenario(raw: unknown, baseDir = process.cwd()): Scenario {
  if (!raw || typeof raw !== "object") throw new Error("Scenario must be a JSON object");
  const s = raw as Scenario;
  const allowed = new Set(["host", "onDocumentComplete", "onClick", "steps", "vars", "data", "$schema", "description"]);
  for (const k of Object.keys(s)) if (!allowed.has(k)) throw new Error(`Unknown scenario key "${k}"`);
  if (s.host) {
    const h = s.host;
    const known = Object.keys(DEFAULT_HOST_CONFIG);
    for (const k of Object.keys(h)) if (!known.includes(k)) throw new Error(`Unknown host option "${k}"`);
    const oneOf = (key: keyof HostConfig, values: string[]) => {
      if (h[key] !== undefined && !values.includes(h[key] as string)) throw new Error(`host.${key} must be one of ${values.join(", ")}`);
    };
    oneOf("documentComplete", ["load", "domcontentloaded", "none"]);
    oneOf("scriptClicks", ["deliver", "drop"]);
    oneOf("unprovenClicks", ["deliver", "drop"]);
    oneOf("replace", ["navigate", "document-write"]);
    oneOf("stringWithoutHtmlTag", ["shown", "loads-as-url"]);
    oneOf("sameHtml", ["reload", "no-reload"]);
    oneOf("replaceTiming", ["immediate", "after-handler"]);
    if (h.captureAttributes !== undefined && !(Array.isArray(h.captureAttributes) && h.captureAttributes.every((a) => typeof a === "string")))
      throw new Error("host.captureAttributes must be an array of attribute names");
    if (h.handledActions !== undefined && h.handledActions !== "*" && !Array.isArray(h.handledActions))
      throw new Error('host.handledActions must be "*" or an array of action names');
  }
  if (s.steps) checkSteps(s.steps, "steps");
  if (s.onDocumentComplete) checkSteps(s.onDocumentComplete.steps, "onDocumentComplete.steps");
  for (const [action, r] of Object.entries(s.onClick ?? {})) checkSteps(r.steps, `onClick.${action}.steps`);

  const fix = (steps: Step[] | undefined) =>
    steps?.map((step) => {
      if ("replaceDocument" in step && step.replaceDocument.file) return { replaceDocument: { ...step.replaceDocument, file: resolve(baseDir, step.replaceDocument.file) } };
      if ("screenshot" in step) return { screenshot: resolve(baseDir, step.screenshot) };
      return step;
    });
  if (s.vars !== undefined && (typeof s.vars !== "object" || s.vars === null || Array.isArray(s.vars))) throw new Error("vars must be an object");
  return {
    host: s.host,
    vars: s.vars,
    data: s.data && Object.fromEntries(Object.entries(s.data).map(([k, v]) => [k, typeof v === "string" ? resolve(baseDir, v) : v])),
    steps: fix(s.steps),
    onDocumentComplete: s.onDocumentComplete && { ...s.onDocumentComplete, steps: fix(s.onDocumentComplete.steps)! },
    onClick: s.onClick && Object.fromEntries(Object.entries(s.onClick).map(([k, r]) => [k, { ...r, steps: fix(r.steps)! }])),
  };
}

export function loadScenario(path: string): Scenario {
  return normalizeScenario(JSON.parse(readFileSync(path, "utf8")), dirname(resolve(path)));
}

/** "480x700", "480" (height kept) or {width, height}. */
export function parseViewport(value: string | { width: number; height?: number }, current: { width: number; height: number }): { width: number; height: number } {
  let width: number;
  let height: number | undefined;
  if (typeof value === "string") {
    const m = /^\s*(\d+)\s*(?:[x×*]\s*(\d+))?\s*$/i.exec(value);
    if (!m) throw new Error(`Viewport must look like 480x700 or 480; got "${value}"`);
    width = Number(m[1]);
    height = m[2] !== undefined ? Number(m[2]) : undefined;
  } else {
    width = value.width;
    height = value.height;
  }
  const h = height ?? current.height;
  if (!(width >= 100 && width <= 8000 && h >= 100 && h <= 8000)) throw new Error(`Viewport ${width}x${h} is out of range (100–8000 px)`);
  return { width, height: h };
}
