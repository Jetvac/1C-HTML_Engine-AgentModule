// Test data for scenarios. Not a generator: the agent brings the data (a JSON file, an inline value, or
// a small module that builds it), and the scenario passes it to page functions at the size it wants.
//
//   "data": { "rows": "rows.json", "big": "make-rows.mjs" }
//   { "call": "app.render", "args": [{ "$json": "rows", "count": 5000 }] }
//
// {"$json": name, "count"?: n} becomes a JSON string (what BSL passes over the bridge); {"$data": ...}
// passes the value itself. With count, an array source is cut or repeated to n items, and a module
// source is called with n. Repeated items get a "_copy" field so keys stay distinguishable.
import { readFileSync } from "node:fs";
import { extname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export type DataSource = string | unknown[] | Record<string, unknown>;
type Generator = (count: number | undefined) => unknown | Promise<unknown>;

const MODULE_EXT = new Set([".mjs", ".js", ".cjs"]);

export class TestData {
  private constructor(private readonly sources: Map<string, unknown | Generator>) {}

  /** Load every source. File paths resolve against baseDir. */
  static async load(sources: Record<string, DataSource> = {}, baseDir = process.cwd()): Promise<TestData> {
    const loaded = new Map<string, unknown | Generator>();
    for (const [name, src] of Object.entries(sources)) {
      if (typeof src !== "string") {
        loaded.set(name, src);
        continue;
      }
      const path = resolve(baseDir, src);
      if (MODULE_EXT.has(extname(path).toLowerCase())) {
        const mod = (await import(pathToFileURL(path).href)) as { default?: unknown };
        if (typeof mod.default !== "function") throw new Error(`Data module ${src} must export a default function (count) => data`);
        loaded.set(name, mod.default as Generator);
      } else {
        try {
          loaded.set(name, JSON.parse(readFileSync(path, "utf8").replace(/^﻿/, "")));
        } catch (e) {
          throw new Error(`Data source "${name}" (${src}): ${(e as Error).message}`);
        }
      }
    }
    return new TestData(loaded);
  }

  get names(): string[] {
    return [...this.sources.keys()];
  }

  /** Replace {"$json"|"$data": name, count?} anywhere inside value. */
  async resolve(value: unknown): Promise<unknown> {
    if (Array.isArray(value)) return Promise.all(value.map((v) => this.resolve(v)));
    if (!value || typeof value !== "object") return value;
    const o = value as Record<string, unknown>;
    const ref = typeof o.$json === "string" ? o.$json : typeof o.$data === "string" ? o.$data : undefined;
    if (ref !== undefined) {
      const count = o.count === undefined ? undefined : Number(o.count);
      if (count !== undefined && !(Number.isInteger(count) && count >= 0)) throw new Error(`count for "${ref}" must be a whole number, got ${JSON.stringify(o.count)}`);
      const data = await this.get(ref, count);
      return typeof o.$json === "string" ? JSON.stringify(data) : data;
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(o)) out[k] = await this.resolve(v);
    return out;
  }

  async get(name: string, count?: number): Promise<unknown> {
    if (!this.sources.has(name)) throw new Error(`Unknown data source "${name}"${this.names.length ? ` (known: ${this.names.join(", ")})` : "; add it under \"data\" or with --data"}`);
    const src = this.sources.get(name);
    if (typeof src === "function") return (src as Generator)(count);
    if (count === undefined) return src;
    if (!Array.isArray(src)) throw new Error(`Data source "${name}" is not an array, so it can't be sized with count`);
    if (!src.length) return [];
    return Array.from({ length: count }, (_, i) => {
      const item = src[i % src.length];
      const copy = Math.floor(i / src.length);
      return copy && item && typeof item === "object" && !Array.isArray(item) ? { ...(item as object), _copy: copy } : item;
    });
  }
}

/** "name=path" (repeatable CLI option) → sources. */
export function parseDataOption(values: string[] = []): Record<string, string> {
  const out: Record<string, string> = {};
  for (const v of values) {
    const i = v.indexOf("=");
    if (i < 1) throw new Error(`--data needs name=path, got "${v}"`);
    out[v.slice(0, i)] = resolve(v.slice(i + 1));
  }
  return out;
}

/** "name=value" (repeatable CLI option) → vars; values parse as JSON when they can. */
export function parseVarOption(values: string[] = []): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const v of values) {
    const i = v.indexOf("=");
    if (i < 1) throw new Error(`--var needs name=value, got "${v}"`);
    const raw = v.slice(i + 1);
    try {
      out[v.slice(0, i)] = JSON.parse(raw);
    } catch {
      out[v.slice(0, i)] = raw;
    }
  }
  return out;
}
