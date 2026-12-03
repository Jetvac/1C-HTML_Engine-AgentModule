// Loading the feature catalog and target profiles shipped with the package.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type Status = "pass" | "fail" | "degraded" | "not-tested" | "blocked-by-host";

export interface Detector {
  type: string;
  [key: string]: unknown;
}

export interface Feature {
  id: string;
  area: string;
  title: string;
  detect: Detector[];
  /** 1C documents this behaviour; not-tested then means "documented, not measured here". */
  documented?: boolean;
  fallback?: string;
  notes?: string;
}

export interface Catalog {
  version: number;
  areas: Record<string, string>;
  features: Feature[];
}

export interface FeatureResult {
  status: Status;
  evidence?: string;
  scope?: string;
  simulate?: Record<string, unknown>;
  details?: Record<string, unknown>;
}

/** Measured behaviour of the host around the field (see profiles/schema.json). */
export interface HostBehaviour {
  documentComplete?: "load" | "domcontentloaded" | "none";
  documentCompleteTimeline?: string;
  replace?: "navigate" | "document-write";
  windowNamePersists?: boolean;
  defaultDoctype?: string;
  onClickWithoutAnchor?: boolean;
  onClickEventData?: string[];
  hrefForm?: string;
  /** What a click on <a href="#x"> does when ПриНажатии leaves СтандартнаяОбработка = Истина. */
  unhandledLinkNavigation?: "replaces-document" | "in-page";
  location?: string;
  /** What the field does with an assigned string that has no "<html": loads-as-url (navigates to it) or shown. */
  stringWithoutHtmlTag?: "loads-as-url" | "shown";
  /** Assigning the string the field already has: no-reload (no new document, no ДокументСформирован) or reload. */
  sameHtml?: "no-reload" | "reload";
  /** When a replacement made inside a handler loads: after-handler (later calls in it reach the old document) or immediate. */
  replaceTiming?: "after-handler" | "immediate";
}

export interface Profile {
  id: string;
  title: string;
  catalogVersion?: number;
  target: Record<string, unknown> & { viewport?: { width: number; height: number; devicePixelRatio?: number } };
  provenance: { kind: string; date?: string; notes?: string };
  features: Record<string, FeatureResult>;
  host?: HostBehaviour;
}

export const DEFAULT_PROFILE = "win-x86-8.3.27.1508-thin";

/** Directory containing catalog/ and profiles/ (works from src/ and dist/). */
export const packageRoot: string = (() => {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (;;) {
    if (existsSync(join(dir, "catalog", "features.json"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) throw new Error("Cannot locate catalog/features.json");
    dir = parent;
  }
})();

/**
 * How to start this CLI in a child process. The portable build's launcher sets ONEC_HTML_EXE to
 * itself; it takes the command line directly, with no script argument.
 */
export function cliCommand(): { command: string; args: string[] } {
  const exe = process.env.ONEC_HTML_EXE;
  if (exe) return { command: exe, args: [] };
  const dist = join(packageRoot, "dist", "cli.js");
  if (existsSync(dist)) return { command: process.execPath, args: [dist] };
  return { command: process.execPath, args: ["--import", "tsx", join(packageRoot, "src", "cli.ts")] };
}

const readJson = <T>(path: string): T => JSON.parse(readFileSync(path, "utf8")) as T;

export function loadCatalog(): Catalog {
  return readJson<Catalog>(join(packageRoot, "catalog", "features.json"));
}

export function listProfiles(): Profile[] {
  const dir = join(packageRoot, "profiles");
  return readdirSync(dir)
    .filter((n) => n.endsWith(".json") && n !== "schema.json")
    .sort()
    .map((n) => readJson<Profile>(join(dir, n)));
}

/** Load a profile by ID (from profiles/) or by path to a .json file. */
export function loadProfile(idOrPath: string = DEFAULT_PROFILE): Profile {
  if (idOrPath.endsWith(".json")) {
    const path = resolve(idOrPath);
    if (!existsSync(path)) throw new Error(`Profile file not found: ${idOrPath}`);
    return readJson<Profile>(path);
  }
  const path = join(packageRoot, "profiles", `${idOrPath}.json`);
  if (!existsSync(path)) {
    const known = listProfiles().map((p) => p.id).join(", ");
    throw new Error(`Unknown profile "${idOrPath}". Known profiles: ${known}`);
  }
  return readJson<Profile>(path);
}

/** Status of a feature in a profile; anything not recorded is not-tested. */
export function statusOf(profile: Profile, featureId: string): FeatureResult {
  return profile.features[featureId] ?? { status: "not-tested" };
}
