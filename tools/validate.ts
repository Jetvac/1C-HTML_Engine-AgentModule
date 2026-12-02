// Validates catalog/features.json and every profiles/*.json:
// JSON Schema conformance, unique feature IDs, known areas, and that
// every feature a profile mentions exists in the catalog.
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Ajv2020 } from "ajv/dist/2020.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const readJson = (p: string): any => JSON.parse(readFileSync(join(root, p), "utf8"));

const errors: string[] = [];
const ajv = new Ajv2020({ allErrors: true, strict: false });

const compiled = new Map<string, ReturnType<typeof ajv.compile>>();

function check(schemaPath: string, dataPath: string): any {
  const data = readJson(dataPath);
  if (!compiled.has(schemaPath)) compiled.set(schemaPath, ajv.compile(readJson(schemaPath)));
  const validate = compiled.get(schemaPath)!;
  if (!validate(data)) {
    for (const e of validate.errors ?? []) errors.push(`${dataPath}${e.instancePath}: ${e.message}`);
  }
  return data;
}

const catalog = check("catalog/schema.json", "catalog/features.json");
const ids = new Set<string>();
for (const f of catalog.features ?? []) {
  if (ids.has(f.id)) errors.push(`catalog: duplicate id ${f.id}`);
  ids.add(f.id);
  if (!(f.area in catalog.areas)) errors.push(`catalog: ${f.id} has unknown area ${f.area}`);
  if (!f.id.startsWith(f.area + ".")) errors.push(`catalog: ${f.id} should start with its area "${f.area}."`);
}

const profileFiles = readdirSync(join(root, "profiles")).filter((n) => n.endsWith(".json") && n !== "schema.json");
for (const name of profileFiles) {
  const path = `profiles/${name}`;
  const profile = check("profiles/schema.json", path);
  if (profile.id + ".json" !== name) errors.push(`${path}: id "${profile.id}" does not match file name`);
  if (profile.catalogVersion !== undefined && profile.catalogVersion > catalog.version)
    errors.push(`${path}: catalogVersion ${profile.catalogVersion} is newer than catalog ${catalog.version}`);
  for (const id of Object.keys(profile.features ?? {})) {
    if (!ids.has(id)) errors.push(`${path}: unknown feature ${id}`);
  }
}

if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
console.log(`OK: ${ids.size} catalog features, ${profileFiles.length} profile(s).`);
