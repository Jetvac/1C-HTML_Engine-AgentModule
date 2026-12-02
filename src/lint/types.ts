import type { Detector, Feature } from "../data.js";

export type Origin = "html" | "css" | "js";

export type Guard = "try" | "check" | undefined;

/** One place where a catalog feature is used. */
export interface Occurrence {
  featureId: string;
  file: string;
  line: number;
  column: number;
  origin: Origin;
  /** Whether the use is protected: inside try { } or inside a feature check for the same name. */
  guard: Guard;
  /** Short source excerpt. */
  text?: string;
}

/** Problems the linter found that are not catalog features (e.g. a script that does not parse). */
export interface Diagnostic {
  id: string;
  severity: Severity;
  message: string;
  file: string;
  line: number;
  column: number;
}

export type Severity = "error" | "warning" | "info";

export interface Position {
  file: string;
  /** 1-based line of the first character of the embedded source. */
  line: number;
  /** 1-based column of the first character of the embedded source. */
  column: number;
}

export interface DetectorEntry<D extends Detector = Detector> {
  feature: Feature;
  detector: D;
}

export interface Sink {
  occurrence(o: Occurrence): void;
  diagnostic(d: Diagnostic): void;
}

/** Map a 1-based (line, column) inside embedded source to file coordinates. */
export function shift(base: Position, line: number, column: number): { line: number; column: number } {
  return line === 1 ? { line: base.line, column: base.column + column - 1 } : { line: base.line + line - 1, column };
}

export function excerpt(s: string, max = 80): string {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > max ? one.slice(0, max - 1) + "…" : one;
}
