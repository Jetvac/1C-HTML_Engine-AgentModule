import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { DEFAULT_PROFILE, loadCatalog, loadProfile, packageRoot, type Feature } from "../src/data.js";
import { Linter, severityOf, type LintReport } from "../src/lint/index.js";
import { compileSyntaxSelector } from "../src/lint/js.js";

const linter = new Linter(loadProfile("win-x64-8.3.25.1286-baseline"));
const fixture = (name: string) => join(packageRoot, "fixtures", "lint", name);
const lintFile = (name: string) => linter.lint([{ file: fixture(name), text: readFileSync(fixture(name), "utf8") }]);
const lintText = (text: string, kind: "html" | "css" | "js" = "html") => linter.lint([{ file: `t.${kind}`, text, kind }]);
const ids = (r: LintReport) => r.findings.map((f) => f.featureId);
const finding = (r: LintReport, id: string) => r.findings.find((f) => f.featureId === id);

describe("catalog", () => {
  it("compiles every js-syntax selector", () => {
    for (const f of loadCatalog().features)
      for (const d of f.detect) if (d.type === "js-syntax") assert.doesNotThrow(() => compileSyntaxSelector(d.node as string), f.id);
  });
});

describe("severityOf", () => {
  const f = (area: string, documented = false) => ({ id: `${area}.x`, area, title: "x", detect: [], documented }) as Feature;
  it("maps statuses", () => {
    assert.equal(severityOf(f("js-api"), "pass", undefined, false), undefined);
    assert.equal(severityOf(f("js-api"), "fail", undefined, false), "error");
    assert.equal(severityOf(f("js-api"), "not-tested", undefined, false), "warning");
    assert.equal(severityOf(f("html"), "degraded", undefined, false), "warning");
    assert.equal(severityOf(f("bridge", true), "not-tested", undefined, false), "info");
  });
  it("js-syntax is always an error and cannot be guarded", () => {
    assert.equal(severityOf(f("js-syntax"), "not-tested", "try", false), "error");
  });
  it("a guarded use is info, but only try guards a throwing access", () => {
    assert.equal(severityOf(f("storage"), "fail", "try", true), "info");
    assert.equal(severityOf(f("storage"), "fail", "check", true), "error");
    assert.equal(severityOf(f("js-api"), "not-tested", "check", false), "info");
  });
});

describe("fixtures", () => {
  it("clean.html has no errors or warnings", () => {
    const r = lintFile("clean.html");
    assert.deepEqual(r.summary, { errors: 0, warnings: 0, infos: 1 });
    assert.deepEqual(ids(r), ["bridge.onClick.anchor"]);
    assert.equal(r.files[0]!.documentMode, "quirks");
    assert.ok(r.passing.some((p) => p.featureId === "css.layout.flexbox"));
  });

  it("violations.html reports the expected features", () => {
    const r = lintFile("violations.html");
    const expected: Record<string, string> = {
      "css.table.cellDisplayBlock": "error",
      "js-syntax.arrowFunctions": "error",
      "js-syntax.esModules": "error",
      "js-syntax.letConst": "error",
      "js-syntax.nullishCoalescing": "error",
      "js-syntax.optionalChaining": "error",
      "legacy.attachEvent": "error",
      "storage.localStorage": "error",
      "bridge.onClick.elementClick": "warning",
      "css.customProperties": "warning",
      "css.layout.flexGap": "warning",
      "css.position.sticky": "warning",
      "html.doctype.standards": "warning",
      "html.input.date": "warning",
      "resource.externalUrl": "warning",
      "storage.sessionStorage": "info",
      "js-api.fetch": "info",
    };
    assert.deepEqual(Object.fromEntries(r.findings.map((f) => [f.featureId, f.severity])), expected);
    assert.equal(r.files[0]!.documentMode, "no-quirks");
    assert.deepEqual(r.diagnostics.map((d) => [d.id, d.line]), [["lint.jsParseError", 30]]);
  });

  it("finds td display:block in both a stylesheet and a style attribute", () => {
    const r = lintFile("violations.html");
    assert.deepEqual(finding(r, "css.table.cellDisplayBlock")!.locations.map((l) => l.line), [7, 16]);
  });

  it("reports event-handler attribute code at its source column", () => {
    const loc = finding(lintFile("violations.html"), "legacy.attachEvent")!.locations[0]!;
    assert.deepEqual([loc.line, loc.column], [18, 20]);
  });
});

describe("detectors", () => {
  it("does not treat gap in a grid rule as flex gap", () => {
    assert.ok(!ids(lintText(".g { display: grid; gap: 4px }", "css")).includes("css.layout.flexGap"));
    assert.ok(ids(lintText(".f { display: flex; gap: 4px }", "css")).includes("css.layout.flexGap"));
  });

  it("only matches td/th display:block for the table rule", () => {
    assert.ok(!ids(lintText("div { display: block }", "css")).includes("css.table.cellDisplayBlock"));
  });

  it("tells a cells-only table reflow from a whole-table reflow", () => {
    const cellsOnly = ids(lintText("@media (max-width: 600px) { td { display: block } }", "css"));
    assert.ok(cellsOnly.includes("css.table.cellDisplayBlock"));
    assert.ok(!cellsOnly.includes("css.table.fullBlockReflow"));
    const whole = ids(lintText("@media (max-width: 600px) { .t, .t tbody, .t tr { display: block } .t td { display: block } }", "css"));
    assert.ok(whole.includes("css.table.fullBlockReflow"));
    assert.ok(!whole.includes("css.table.cellDisplayBlock"));
  });

  it("does not call tbody display:block alone a full-table reflow", () => {
    const found = ids(lintText("tbody { display: block }", "css"));
    assert.ok(!found.includes("css.table.fullBlockReflow"));
    assert.ok(!found.includes("css.table.cellDisplayBlock"));
  });

  it("reads {{PLACEHOLDERS}} as 0 and keeps source positions", () => {
    const r = lintText('<div style="width:{{PERCENT}}%"></div>\n<script>restore({{SCROLL_TOP}}); let x = localStorage;</script>');
    assert.equal(r.diagnostics.filter((d) => d.id === "lint.jsParseError").length, 0);
    assert.deepEqual(r.files[0]!.placeholders, { count: 2, names: ["PERCENT", "SCROLL_TOP"] });
    const loc = finding(r, "storage.localStorage")!.locations[0]!;
    assert.deepEqual([loc.line, loc.column], [2, 42]);
    const raw = new Linter(loadProfile("win-x64-8.3.25.1286-baseline"), undefined, { placeholders: false }).lint([{ file: "t.html", text: "<script>f({{A}});</script>" }]);
    assert.equal(raw.diagnostics[0]!.id, "lint.jsParseError");
  });

  it("ignores property names that only look like globals", () => {
    assert.deepEqual(ids(lintText("var o = { fetch: 1 }; o.fetch;", "js")), []);
  });

  it("ignores writes to a same-named property of the page's own object", () => {
    assert.deepEqual(ids(lintText("var r = {}; r.attachEvent = 1;", "js")), []);
    assert.deepEqual(ids(lintText("document.cookie = 'a=1';", "js")), ["storage.cookies"]);
  });

  it("detects window.X as the global X", () => {
    assert.deepEqual(ids(lintText("window.fetch('/a');", "js")), ["js-api.fetch"]);
  });

  it("checks around a function declaration do not guard its body", () => {
    const r = lintText("if (window.fetch) { function load() { fetch('/a'); } }", "js");
    const guards = finding(r, "js-api.fetch")!.locations.map((l) => l.guard ?? "none");
    assert.deepEqual(guards, ["check", "none"]);
  });

  it("a feature check inside try still counts as try", () => {
    const r = lintText("try { if (localStorage) {} } catch (e) {}", "js");
    assert.equal(finding(r, "storage.localStorage")!.locations[0]!.guard, "try");
  });

  it("ignores non-JS script types", () => {
    assert.equal(lintText('<html><script type="application/json">{"a": () => 1}</script></html>').diagnostics.length, 0);
  });

  it("flags a page without <html: error where measured, warning where not", () => {
    const measured = new Linter(loadProfile("win-x86-8.3.27.1508-thin"));
    for (const text of ["<p>x</p>", "<!doctype html><p>x</p>", "<body>x</body>"]) {
      const d = measured.lint([{ file: "t.html", text }]).diagnostics.find((x) => x.id === "lint.noHtmlTag");
      assert.equal(d?.severity, "error", text);
    }
    assert.equal(measured.lint([{ file: "t.html", text: "<HTML><p>x</p></HTML>" }]).diagnostics.length, 0);
    assert.equal(lintText("<p>x</p>").diagnostics.find((x) => x.id === "lint.noHtmlTag")?.severity, "warning");
  });

  it("flags a link made tabbable with tabindex=0, an error where Tab was measured to skip links", () => {
    const html = '<html><a href="#a" tabindex="0">a</a><a href="#b" tabindex="-1">b</a><button tabindex="0">c</button></html>';
    const measured = finding(new Linter(loadProfile("win-x86-8.3.27.1508-thin")).lint([{ file: "t.html", text: html }]), "html.focus.tabToLinks");
    assert.equal(measured?.severity, "error");
    assert.equal(measured?.locations.length, 1);
    assert.equal(finding(lintText(html), "html.focus.tabToLinks")?.severity, "warning");
  });

  it("reports scripts that do not parse", () => {
    const r = lintText("<script>var = ;</script>");
    assert.equal(r.diagnostics[0]!.id, "lint.jsParseError");
    assert.equal(r.summary.errors, 1);
  });
});

describe("cli", () => {
  const cli = (...args: string[]) =>
    spawnSync(process.execPath, ["--import", "tsx", join(packageRoot, "src", "cli.ts"), ...args], { encoding: "utf8", cwd: packageRoot });

  it("exits 0 for a clean page and prints JSON when not a TTY", () => {
    const r = cli("lint", fixture("clean.html"), "--profile", "win-x64-8.3.25.1286-baseline", "--fail-on", "error");
    assert.equal(r.status, 0, r.stderr);
    const d = cli("lint", fixture("clean.html"));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(d.stdout).profile.id, DEFAULT_PROFILE);
  });

  it("exits 1 when there are errors", () => {
    assert.equal(cli("lint", fixture("violations.html"), "--profile", "win-x64-8.3.25.1286-baseline").status, 1);
  });

  it("--fail-on warning fails on warnings only when present", () => {
    assert.equal(cli("lint", fixture("clean.html"), "--profile", "win-x64-8.3.25.1286-baseline", "--fail-on", "warning").status, 0);
  });

  it("exits 2 for an unknown profile", () => {
    const r = cli("lint", fixture("clean.html"), "--profile", "nope");
    assert.equal(r.status, 2);
    assert.match(r.stderr, /Unknown profile/);
  });

  it("lists profiles", () => {
    const r = cli("profile", "list", "--format", "json");
    assert.equal(r.status, 0);
    const list = JSON.parse(r.stdout) as { id: string; default: boolean }[];
    assert.deepEqual(list.filter((p) => p.default).map((p) => p.id), [DEFAULT_PROFILE]);
  });
});
