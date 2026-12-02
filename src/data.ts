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
}

export interface Profile {
  id: string;
  title: string;
  catalogVersion?: number;
  target: Record<string, unknown> & { viewport?: { width: number; height: number } };
  provenance: { kind: string; date?: string; notes?: string };
  features: Record<string, FeatureResult>;
}

export const DEFAULT_PROFILE = "win-x64-8.3.25.1286-baseline";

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
