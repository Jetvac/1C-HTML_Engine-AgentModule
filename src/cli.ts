#!/usr/bin/env node
// onec-html command line.
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { DEFAULT_PROFILE, listProfiles, loadCatalog, loadProfile, statusOf } from "./data.js";
import { formatText } from "./lint/format.js";
import { Linter, type LintInput } from "./lint/index.js";

const USAGE = `Usage:
  onec-html lint <file...|-> [--profile <id|path.json>] [--format text|json] [--fail-on error|warning|never] [--kind html|css|js]
  onec-html profile list [--format text|json]
  onec-html profile show [<id>] [--format text|json]

Lint checks HTML/CSS/JS for features the target 1C HTML Document Field does not support.
Use "-" to read from stdin. Default profile: ${DEFAULT_PROFILE}.

Exit codes: 0 = no findings at or above --fail-on (default: error), 1 = findings, 2 = usage or tool error.`;

function main(argv: string[]): number {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      profile: { type: "string", short: "p" },
      format: { type: "string", short: "f" },
      "fail-on": { type: "string" },
      kind: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [command, ...rest] = positionals;
  const format = values.format ?? (process.stdout.isTTY ? "text" : "json");
  if (format !== "text" && format !== "json") throw new UsageError(`Unknown --format ${format}`);

  if (values.help || !command) {
    console.log(USAGE);
    return command || values.help ? 0 : 2;
  }

  if (command === "lint") {
    if (!rest.length) throw new UsageError("lint needs at least one file (or - for stdin)");
    const kind = values.kind as LintInput["kind"];
    if (kind && !["html", "css", "js"].includes(kind)) throw new UsageError(`Unknown --kind ${kind}`);
    const inputs: LintInput[] = rest.map((file) =>
      file === "-" ? { file: "<stdin>", text: readFileSync(0, "utf8"), kind: kind ?? "html" } : { file, text: readFileSync(file, "utf8"), kind },
    );
    const report = new Linter(loadProfile(values.profile)).lint(inputs);
    console.log(format === "json" ? JSON.stringify(report, null, 2) : formatText(report, { color: process.stdout.isTTY }));
    const failOn = values["fail-on"] ?? "error";
    if (!["error", "warning", "never"].includes(failOn)) throw new UsageError(`Unknown --fail-on ${failOn}`);
    const failed = failOn === "error" ? report.summary.errors > 0 : failOn === "warning" ? report.summary.errors + report.summary.warnings > 0 : false;
    return failed ? 1 : 0;
  }

  if (command === "profile") {
    const [sub, id] = rest;
    if (sub === "list") {
      const profiles = listProfiles().map((p) => ({ id: p.id, title: p.title, provenance: p.provenance.kind, default: p.id === DEFAULT_PROFILE }));
      console.log(format === "json" ? JSON.stringify(profiles, null, 2) : profiles.map((p) => `${p.id}${p.default ? " (default)" : ""}  ${p.title}  [${p.provenance}]`).join("\n"));
      return 0;
    }
    if (sub === "show") {
      const profile = loadProfile(id ?? values.profile ?? DEFAULT_PROFILE);
      const catalog = loadCatalog();
      const features = catalog.features.map((f) => ({ id: f.id, title: f.title, ...statusOf(profile, f.id), fallback: f.fallback }));
      if (format === "json") {
        console.log(JSON.stringify({ ...profile, features }, null, 2));
      } else {
        console.log(`${profile.id}: ${profile.title} [${profile.provenance.kind}]`);
        for (const f of features) console.log(`  ${f.status.padEnd(15)} ${f.id}${f.scope ? `  (${f.scope})` : ""}`);
      }
      return 0;
    }
    throw new UsageError("profile needs list or show");
  }

  throw new UsageError(`Unknown command ${command}`);
}

class UsageError extends Error {}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (err) {
  const e = err as Error;
  console.error(`onec-html: ${e.message}`);
  if (err instanceof UsageError) console.error(`\n${USAGE}`);
  process.exitCode = 2;
}
