// HTML detectors (html-doctype, html-element, html-attr) and extraction of embedded CSS/JS.
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parse } from "parse5";
import type { Detector } from "../data.js";
import { analyzeCss, type cssDetectors } from "./css.js";
import { analyzeJs, type jsDetectors } from "./js.js";
import { excerpt, type DetectorEntry, type Sink } from "./types.js";

type HtmlNode = Record<string, any>;

export interface HtmlDetectors {
  doctype: DetectorEntry[];
  element: DetectorEntry<Detector & { name: string }>[];
  attr: DetectorEntry<Detector & { element?: string; attr: string; value?: string; prefix?: string }>[];
  css: ReturnType<typeof cssDetectors>;
  js: ReturnType<typeof jsDetectors>;
}

export interface HtmlResult {
  /** parse5's document mode: "quirks" (BackCompat), "limited-quirks" or "no-quirks" (CSS1Compat). */
  documentMode: string;
  doctype: string;
  /** Local files pulled in by <script src> / <link rel=stylesheet>. */
  linked: string[];
}

const JS_TYPES = new Set(["", "text/javascript", "application/javascript", "module"]);

const isExternal = (url: string) => /^[a-z][a-z0-9+.-]*:|^\/\//i.test(url);

export function analyzeHtml(html: string, file: string, detectors: HtmlDetectors, sink: Sink): HtmlResult {
  const doc = parse(html, { sourceCodeLocationInfo: true }) as unknown as HtmlNode;
  const baseDir = file === "<stdin>" ? process.cwd() : dirname(resolve(file));
  const linked: string[] = [];

  const doctypeNode = (doc.childNodes as HtmlNode[]).find((n) => n.nodeName === "#documentType");
  const doctype = doctypeNode
    ? `<!DOCTYPE ${doctypeNode.name}${doctypeNode.publicId ? ` PUBLIC "${doctypeNode.publicId}"` : ""}${doctypeNode.systemId ? ` "${doctypeNode.systemId}"` : ""}>`
    : "none";
  if (doc.mode === "no-quirks" && doctypeNode) {
    const loc = doctypeNode.sourceCodeLocation ?? { startLine: 1, startCol: 1 };
    for (const { feature } of detectors.doctype) {
      sink.occurrence({ featureId: feature.id, file, line: loc.startLine, column: loc.startCol, origin: "html", guard: undefined, text: doctype });
    }
  }

  const loadLinked = (url: string): { path: string; text: string } | undefined => {
    if (!url || isExternal(url)) return undefined;
    const path = resolve(baseDir, url.split(/[?#]/)[0]!);
    if (!existsSync(path)) {
      return undefined;
    }
    linked.push(path);
    return { path, text: readFileSync(path, "utf8") };
  };

  const walk = (node: HtmlNode) => {
    if (node.tagName) visitElement(node);
    for (const child of (node.childNodes as HtmlNode[] | undefined) ?? []) walk(child);
    if (node.content) walk(node.content); // <template> contents
  };

  const visitElement = (el: HtmlNode) => {
    const tag = (el.tagName as string).toLowerCase();
    const loc = el.sourceCodeLocation ?? {};
    const elLine = loc.startLine ?? 1;
    const elCol = loc.startCol ?? 1;
    const attrs = new Map<string, string>((el.attrs as { name: string; value: string }[]).map((a) => [a.name.toLowerCase(), a.value]));
    const attrLoc = (name: string) => {
      const a = loc.attrs?.[name];
      return a ? { line: a.startLine as number, column: a.startCol as number } : { line: elLine, column: elCol };
    };

    for (const { feature, detector } of detectors.element) {
      if (tag === detector.name) sink.occurrence({ featureId: feature.id, file, line: elLine, column: elCol, origin: "html", guard: undefined, text: `<${tag}>` });
    }

    for (const [name, value] of attrs) {
      for (const { feature, detector } of detectors.attr) {
        if (detector.attr !== name) continue;
        if (detector.element && detector.element !== tag) continue;
        const v = value.trim().toLowerCase();
        if (detector.value !== undefined && v !== detector.value) continue;
        if (detector.prefix !== undefined && !v.startsWith(detector.prefix)) continue;
        sink.occurrence({ featureId: feature.id, file, ...attrLoc(name), origin: "html", guard: undefined, text: excerpt(`<${tag} ${name}="${value}">`) });
      }

      if (name === "style") {
        const at = attrLoc(name);
        analyzeCss(value, { file, ...at }, detectors.css, sink, tag);
      }
      if (name.startsWith("on") && value.trim()) {
        const at = attrLoc(name);
        analyzeJs(value, { file, line: at.line, column: at.column + name.length + 2 }, detectors.js, sink, { handler: true });
      }
    }

    if (tag === "script") {
      const type = (attrs.get("type") ?? "").trim().toLowerCase();
      if (!JS_TYPES.has(type)) return; // JSON data blocks, templates, etc.
      const module = type === "module";
      const src = attrs.get("src");
      if (src !== undefined) {
        const linkedFile = loadLinked(src);
        if (linkedFile) analyzeJs(linkedFile.text, { file: linkedFile.path, line: 1, column: 1 }, detectors.js, sink, { module });
        return;
      }
      const text = (el.childNodes as HtmlNode[])[0];
      if (text?.nodeName === "#text" && text.value.trim()) {
        const tl = text.sourceCodeLocation ?? { startLine: elLine, startCol: elCol };
        analyzeJs(text.value, { file, line: tl.startLine, column: tl.startCol }, detectors.js, sink, { module });
      }
    }

    if (tag === "style") {
      const text = (el.childNodes as HtmlNode[])[0];
      if (text?.nodeName === "#text" && text.value.trim()) {
        const tl = text.sourceCodeLocation ?? { startLine: elLine, startCol: elCol };
        analyzeCss(text.value, { file, line: tl.startLine, column: tl.startCol }, detectors.css, sink);
      }
    }

    if (tag === "link" && /\bstylesheet\b/i.test(attrs.get("rel") ?? "")) {
      const linkedFile = loadLinked(attrs.get("href") ?? "");
      if (linkedFile) analyzeCss(linkedFile.text, { file: linkedFile.path, line: 1, column: 1 }, detectors.css, sink);
    }
  };

  walk(doc);
  return { documentMode: doc.mode as string, doctype, linked };
}
