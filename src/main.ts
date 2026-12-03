// onec-html command line: run(argv) returns the exit code. Kept free of top-level await so the
// portable launcher can load it with require().
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { DEFAULT_PROFILE, listProfiles, loadCatalog, loadProfile, statusOf, type Profile } from "./data.js";
import { formatRunText } from "./emulator/format.js";
import { formatText } from "./lint/format.js";
import { Linter, type LintInput } from "./lint/index.js";

const USAGE = `Usage:
  onec-html lint <file...|-> [--profile <id|path.json>] [--format text|json] [--fail-on error|warning|never] [--kind html|css|js]
  onec-html run <file|-> [--profile <id|path.json>] [--viewport 480x700] [--slow-ms 300] [--mode generated|template] [--raw] [--screenshot out.png] [--full-page]
                         [--scenario s.json] [--browser webkit|chromium] [--settle <ms>] [--allow-network]
                         [--format text|json] [--fail-on ...]
                         [--data name=rows.json|gen.mjs ...] [--var name=value ...] [--sweep count=100,1000,10000]
  onec-html run --url <url> [same options]
  onec-html preview <file> [same options as run] [--no-watch]
  onec-html verify <file|-> [--scenario s.json] [--data ...] [--var ...] [--viewport 641x759] [--screenshot out.png]
                         [--platform <1cv8.exe>] [--timeout <s>] [--settle <ms>] [--rebuild] [--keep-job] [--format ...] [--fail-on ...]
  onec-html probe build [--platform <1cv8.exe>] [--out build/probe] [--sources-only]
  onec-html probe run [--manual] [--platform <1cv8.exe>] [--out build/probe]
  onec-html probe import <report.json...> [--id <profile-id>] [--dry-run]
  onec-html profile list [--format text|json]
  onec-html profile show [<id>] [--format text|json]
  onec-html install-browser [webkit|chromium]
  onec-html docs build | check
  onec-html mcp

lint  Checks HTML/CSS/JS statically for features the target 1C HTML Document Field does not support.
run   Loads the page in Playwright WebKit with the profile's simulations (storage throwing, date input
      downgrade, missing APIs removed) in a 641x759 field; --viewport sets another size.
      It reports document mode, errors, blocked requests and overflow, and includes the lint result. All run results are SIMULATED, not measured in 1C.
      Modes: generated (default; like a BSL-generated string, no base URL) or template (serves the
      file's folder on 127.0.0.1 so relative assets load). --raw turns simulations off for comparison.
      A mock 1C host fires ДокументСформирован, turns data-action anchor clicks into OnClick,
      and runs the --scenario: user steps (click, press, type, ...) and BSL-like reactions
      (call page functions, patch nodes, replace the document). See docs/scenarios.md.
      Needs a browser once: onec-html install-browser

      --data/--var feed a scenario test data and values; --sweep reruns it per value and compares timings.
      The report has a performance section: load, call (script + layout) and step times, main-thread stalls.

preview
      Opens the page in a visible WebKit window with the same simulations and mock host, for a person to
      look at and click. Host events print as they happen; saving the file replaces the document.
      Close the window, press Ctrl+C, or type q and Enter to get the report.

verify
      Runs the page in a real 1C HTML document field (MEASURED): starts the thin client with a small
      processor, plays the same --scenario (BSL steps natively; user steps as script-dispatched events),
      and reports errors, console, OnClick/ДокументСформирован, call results and a screenshot of the
      1C window. Needs 1C:Enterprise on this machine (Windows; the training edition works).

probe Builds and runs the 1C probe (an external data processor hosting a self-checking page) and imports
      its report as profiles. Needs 1C:Enterprise on this machine for build/run. See docs/probe.md.

docs  Regenerates docs/profiles/*.md and the status blocks in AGENTS.md and skills/1c-html/SKILL.md from the
      profiles. "check" writes nothing and exits 1 if anything is stale.
mcp   Runs an MCP server on stdio: get_rules, lint_html, run_page, verify_page, preview_page, list_profiles, show_profile.

Use "-" to read from stdin. Default profile: ${DEFAULT_PROFILE}.
Output is text on a terminal and JSON otherwise.
Exit codes: 0 = nothing at or above --fail-on (default: error), 1 = findings, 2 = usage or tool error.`;

class UsageError extends Error {}

function failed(summary: { errors: number; warnings: number }, failOn: string): boolean {
  if (!["error", "warning", "never"].includes(failOn)) throw new UsageError(`Unknown --fail-on ${failOn}`);
  return failOn === "error" ? summary.errors > 0 : failOn === "warning" ? summary.errors + summary.warnings > 0 : false;
}

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      profile: { type: "string", short: "p" },
      format: { type: "string", short: "f" },
      "fail-on": { type: "string" },
      kind: { type: "string" },
      mode: { type: "string" },
      url: { type: "string" },
      raw: { type: "boolean" },
      screenshot: { type: "string" },
      "full-page": { type: "boolean" },
      browser: { type: "string" },
      settle: { type: "string" },
      "allow-network": { type: "boolean" },
      scenario: { type: "string" },
      viewport: { type: "string" },
      "slow-ms": { type: "string" },
      data: { type: "string", multiple: true },
      var: { type: "string", multiple: true },
      sweep: { type: "string" },
      "no-watch": { type: "boolean" },
      out: { type: "string" },
      platform: { type: "string" },
      "sources-only": { type: "boolean" },
      manual: { type: "boolean" },
      id: { type: "string" },
      "dry-run": { type: "boolean" },
      timeout: { type: "string" },
      rebuild: { type: "boolean" },
      "keep-job": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [command, ...rest] = positionals;
  const format = values.format ?? (process.stdout.isTTY ? "text" : "json");
  if (format !== "text" && format !== "json") throw new UsageError(`Unknown --format ${format}`);
  const failOn = values["fail-on"] ?? "error";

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
    return failed(report.summary, failOn) ? 1 : 0;
  }

  if (command === "run" || command === "preview") {
    const mode = values.mode ?? (values.url ? "url" : "generated");
    if (!["generated", "template", "url"].includes(mode)) throw new UsageError(`Unknown --mode ${mode}`);
    if (mode === "url" && !values.url) throw new UsageError("--mode url needs --url");
    if (mode !== "url" && rest.length !== 1) throw new UsageError("run needs exactly one file (or - for stdin)");
    const engine = values.browser ?? "webkit";
    if (engine !== "webkit" && engine !== "chromium") throw new UsageError(`Unknown --browser ${engine}`);
    const settleMs = values.settle !== undefined ? Number(values.settle) : undefined;
    if (settleMs !== undefined && !(settleMs >= 0)) throw new UsageError("--settle must be a number of milliseconds");
    const file = rest[0];
    const html = mode === "url" ? undefined : file === "-" ? readFileSync(0, "utf8") : readFileSync(file!, "utf8");

    const { runPage, runSweep, formatSweepText } = await import("./emulator/index.js");
    const { loadScenario } = await import("./emulator/scenario.js");
    const { parseDataOption, parseVarOption } = await import("./emulator/testdata.js");
    const scenario = values.scenario ? loadScenario(values.scenario) : undefined;
    const runOptions: Parameters<typeof runPage>[0] = {
      profile: loadProfile(values.profile),
      html,
      file: mode === "url" ? undefined : file === "-" ? "<stdin>" : file,
      url: values.url,
      mode: mode as "generated" | "template" | "url",
      engine,
      raw: values.raw,
      settleMs,
      screenshot: values.screenshot,
      fullPage: values["full-page"],
      allowNetwork: values["allow-network"],
      scenario,
      viewport: values.viewport,
      slowMs: values["slow-ms"] !== undefined ? Number(values["slow-ms"]) : undefined,
      data: parseDataOption(values.data),
      vars: parseVarOption(values.var),
    };
    if (command === "preview") {
      runOptions.preview = { log: (line) => console.error(line), watch: !values["no-watch"] };
      const report = await runPage(runOptions);
      console.log(format === "json" ? JSON.stringify(report, null, 2) : formatRunText(report, { color: process.stdout.isTTY }));
      return 0;
    }
    if (values.sweep) {
      const m = /^([\w.-]+)=(.+)$/.exec(values.sweep);
      if (!m) throw new UsageError('--sweep needs name=v1,v2,..., e.g. --sweep count=100,1000,10000');
      const sweepValues = m[2]!.split(",").map((v) => (/^-?\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : v.trim()));
      const sweep = await runSweep(runOptions, { name: m[1]!, values: sweepValues });
      console.log(format === "json" ? JSON.stringify(sweep, null, 2) : formatSweepText(sweep));
      return failed(sweep.summary, failOn) ? 1 : 0;
    }
    const report = await runPage(runOptions);
    console.log(format === "json" ? JSON.stringify(report, null, 2) : formatRunText(report, { color: process.stdout.isTTY }));
    return failed(report.summary, failOn) ? 1 : 0;
  }

  if (command === "verify") {
    if (rest.length !== 1) throw new UsageError("verify needs exactly one file (or - for stdin)");
    const file = rest[0]!;
    const { verifyPage, formatVerifyText } = await import("./verify/index.js");
    const { loadScenario } = await import("./emulator/scenario.js");
    const { parseDataOption, parseVarOption } = await import("./emulator/testdata.js");
    const timeout = values.timeout !== undefined ? Number(values.timeout) : undefined;
    if (timeout !== undefined && !(timeout > 0)) throw new UsageError("--timeout must be a number of seconds");
    const settleMs = values.settle !== undefined ? Number(values.settle) : undefined;
    if (settleMs !== undefined && !(settleMs >= 0)) throw new UsageError("--settle must be a number of milliseconds");
    const report = await verifyPage({
      html: file === "-" ? readFileSync(0, "utf8") : readFileSync(file, "utf8"),
      file: file === "-" ? "<stdin>" : file,
      profile: loadProfile(values.profile),
      scenario: values.scenario ? loadScenario(values.scenario) : undefined,
      data: parseDataOption(values.data),
      vars: parseVarOption(values.var),
      viewport: values.viewport,
      screenshot: values.screenshot,
      platform: values.platform,
      timeoutMs: timeout !== undefined ? timeout * 1000 : undefined,
      settleMs,
      rebuild: values.rebuild,
      keepJob: values["keep-job"],
      log: (line) => console.error(line),
    });
    console.log(format === "json" ? JSON.stringify(report, null, 2) : formatVerifyText(report, { color: process.stdout.isTTY }));
    return failed(report.summary, failOn) ? 1 : 0;
  }

  if (command === "probe") {
    const [sub] = rest;
    const { join, resolve } = await import("node:path");
    const { packageRoot } = await import("./data.js");
    const outDir = resolve(values.out ?? join(process.cwd(), "build", "probe"));
    if (sub === "build" || sub === "run") {
      const probe = await import("./probe/build.js");
      if (sub === "build" && values["sources-only"]) {
        console.log(`Sources: ${probe.writeSources(join(outDir, "src"))}`);
        return 0;
      }
      const platform = values.platform ?? probe.findPlatform();
      if (!platform) throw new Error("1C:Enterprise not found. Pass --platform <path to 1cv8.exe>, or use --sources-only.");
      if (sub === "build") {
        console.log(`Platform: ${platform}\nBuilt: ${probe.buildEpf(platform, outDir)}`);
        return 0;
      }
      const report = join(outDir, values.manual ? "report-manual.json" : "report-auto.json");
      probe.runProbe(platform, outDir, { auto: !values.manual, report });
      console.log(
        values.manual
          ? `1C is starting. Do the steps on the probe page, then press "Собрать отчет". The report will be written to:\n${report}\nThen run: onec-html probe import "${report}"`
          : `Report: ${report}\nNext: onec-html probe import "${report}"`,
      );
      return 0;
    }
    if (sub === "import") {
      const files = rest.slice(1);
      if (!files.length) throw new UsageError("probe import needs at least one report file");
      const { importProbeReports, carryOver } = await import("./probe/import.js");
      const { existsSync, writeFileSync } = await import("node:fs");
      const reports = files.map((f) => JSON.parse(readFileSync(f, "utf8").replace(/^\ufeff/, "")));
      const result = importProbeReports(reports, { id: values.id });
      for (const w of result.warnings) console.error(`warning: ${w}`);
      for (const imported of result.profiles) {
        const path = join(packageRoot, "profiles", `${imported.id}.json`);
        let profile = imported;
        let change = "";
        if (existsSync(path)) {
          const old = JSON.parse(readFileSync(path, "utf8")) as Profile;
          const merged = carryOver(old, imported);
          profile = merged.profile;
          if (merged.kept.length) console.error(`note: kept from the existing ${imported.id}.json (not measured by these reports): ${merged.kept.join(", ")}`);
          const changed = Object.entries(profile.features).filter(([id, f]) => old.features[id]?.status !== f.status).map(([id, f]) => `${id}: ${old.features[id]?.status ?? "(none)"} -> ${f.status}`);
          change = changed.length ? `\n  changes:\n    ${changed.join("\n    ")}` : "\n  no status changes";
        }
        const counts: Record<string, number> = {};
        for (const f of Object.values(profile.features)) counts[f.status] = (counts[f.status] ?? 0) + 1;
        const summary = Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(", ");
        if (!values["dry-run"]) writeFileSync(path, JSON.stringify(profile, null, 2) + "\n");
        console.log(`${values["dry-run"] ? "Would write" : "Wrote"} ${path}: ${summary}${change}`);
      }
      return 0;
    }
    throw new UsageError("probe needs build, run or import");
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

  if (command === "install-browser") {
    const engine = rest[0] ?? "webkit";
    if (engine !== "webkit" && engine !== "chromium") throw new UsageError(`Unknown browser ${engine}`);
    // Use this package's own Playwright, so the browser build matches it (a global npx playwright may differ).
    const { createRequire } = await import("node:module");
    const { spawnSync } = await import("node:child_process");
    const { dirname, join } = await import("node:path");
    const dir = dirname(createRequire(import.meta.url).resolve("playwright/package.json"));
    // The portable launcher runs Playwright's CLI itself (there is no node.exe beside it).
    const exe = process.env.ONEC_HTML_EXE;
    const r = exe
      ? spawnSync(exe, ["__playwright", "install", engine], { stdio: "inherit" })
      : spawnSync(process.execPath, [join(dir, "cli.js"), "install", engine], { stdio: "inherit" });
    return r.status ?? 2;
  }

  if (command === "docs") {
    const [sub] = rest;
    if (sub !== "build" && sub !== "check") throw new UsageError("docs needs build or check");
    const { buildDocs } = await import("./docs.js");
    const result = buildDocs({ write: sub === "build" });
    for (const o of result.orphaned) console.error(`warning: ${o} belongs to no profile`);
    const list = result.changed.map((f) => `\n  ${f}`).join("");
    if (sub === "build") {
      console.log(result.changed.length ? `Updated:${list}` : "Docs are up to date.");
      return 0;
    }
    if (!result.changed.length) {
      console.log("Docs are up to date.");
      return 0;
    }
    console.log(`Stale (run: onec-html docs build):${list}`);
    return 1;
  }

  if (command === "mcp") {
    const { serveMcp } = await import("./mcp.js");
    await serveMcp();
    return 0;
  }

  throw new UsageError(`Unknown command ${command}`);
}

/** Runs one command and returns its exit code. */
export async function run(argv: string[]): Promise<number> {
  try {
    return await main(argv);
  } catch (err) {
    console.error(`onec-html: ${(err as Error).message}`);
    if (err instanceof UsageError) console.error(`\n${USAGE}`);
    return 2;
  }
}
