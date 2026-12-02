import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { before, describe, it } from "node:test";
import { Ajv2020 } from "ajv/dist/2020.js";
import { packageRoot } from "../src/data.js";
import { bslStringLiteral, buildModule } from "../src/probe/build.js";
import { importProbeReport, scrubHref, type ProbeReport } from "../src/probe/import.js";

const fixture = JSON.parse(readFileSync(join(packageRoot, "fixtures", "probe", "report-8.3.27-thin-auto.json"), "utf8")) as ProbeReport;
const schema = JSON.parse(readFileSync(join(packageRoot, "profiles", "schema.json"), "utf8"));

describe("probe import (8.3.27 thin client, automatic run)", () => {
  const { profiles, warnings } = importProbeReport(fixture, { date: "2026-12-02" });
  const [quirks, standards] = profiles;

  it("produces a quirks and a standards profile that match the schema", () => {
    assert.deepEqual(profiles.map((p) => p.id), ["win-x86-8.3.27.1508-thin", "win-x86-8.3.27.1508-thin-standards"]);
    const validate = new Ajv2020({ allErrors: true, strict: false }).compile(schema);
    for (const p of profiles) assert.ok(validate(p), JSON.stringify(validate.errors));
    assert.deepEqual(warnings, []);
  });

  it("records the target", () => {
    assert.equal(quirks!.target.platform, "8.3.27.1508");
    assert.equal(quirks!.target.client, "thin");
    assert.equal(quirks!.target.compatMode, "BackCompat");
    assert.equal(standards!.target.compatMode, "CSS1Compat");
    assert.equal(quirks!.provenance.kind, "probe-run");
  });

  it("maps measured page features", () => {
    const f = quirks!.features;
    assert.equal(f["js-syntax.arrowFunctions"]!.status, "pass");
    assert.equal(f["js-syntax.optionalChaining"]!.status, "fail");
    assert.equal(f["js-api.fetch"]!.status, "fail");
    assert.equal(f["css.table.cellDisplayBlock"]!.status, "fail");
    assert.equal(standards!.features["css.table.cellDisplayBlock"]!.status, "pass");
    assert.equal(f["html.doctype.standards"]!.status, "pass", "taken from the standards variant");
    assert.deepEqual(f["storage.localStorage"]!.simulate, { throw: "SecurityError", message: "The operation is insecure." });
  });

  it("maps host-side checks and click delivery", () => {
    const f = quirks!.features;
    for (const id of ["host.dom.getElementById", "host.dom.innerHTML", "host.dom.collectionIndexing", "host.callPageFunction", "bridge.documentComplete"]) assert.equal(f[id]!.status, "pass", id);
    assert.equal(f["bridge.onClick.elementClick"]!.status, "pass");
    assert.equal(f["bridge.onClick.dispatchEvent"]!.status, "pass");
    assert.equal(f["bridge.onClick.cancelNavigation"]!.status, "pass");
    assert.equal(f["bridge.onClick.keyboard"], undefined, "no Enter activation in this run");
    assert.match(f["host.callPageFunction"]!.evidence!, /Дата→undefined:undefined/);
  });

  it("records host behaviour", () => {
    assert.equal(quirks!.host!.documentComplete, "domcontentloaded");
    assert.equal(quirks!.host!.replace, "navigate");
    assert.equal(quirks!.host!.windowNamePersists, false);
    assert.equal(quirks!.host!.onClickWithoutAnchor, true);
    assert.match(quirks!.host!.defaultDoctype!, /HTML 4\.0 Transitional/);
    assert.ok(quirks!.host!.onClickEventData!.includes("Anchor"));
  });

  it("refuses a report whose host part failed to serialize", () => {
    const broken = { ...fixture, host: { serializationError: "x" } } as unknown as ProbeReport;
    assert.throws(() => importProbeReport(broken), /failed to serialize/);
  });
});

describe("probe build", () => {
  it("escapes a page into a BSL string literal", () => {
    assert.equal(bslStringLiteral('a "b"\nc'), '"a ""b""\n\t|c"');
  });

  it("embeds the probe page into the form module", () => {
    const module = buildModule();
    assert.ok(module.includes("Функция ТекстСтраницыПробы()"));
    assert.ok(!module.includes("@@PROBE_PAGE@@"));
    assert.ok(module.includes('data-action=""probe-plain""'));
  });

  it("scrubs local infobase paths from hrefs", () => {
    assert.equal(scrubHref("e1c://filev/D/Some/Path/ib#x"), "e1c://filev/<infobase>#x");
  });
});

describe("probe page in WebKit", { timeout: 60_000 }, () => {
  let webkitInstalled = true;
  before(async () => {
    const { webkit } = await import("playwright");
    webkitInstalled = existsSync(webkit.executablePath());
  });

  it("reports every page-measurable catalog feature without script errors", async (t) => {
    if (!webkitInstalled) return t.skip("WebKit not installed");
    const { webkit } = await import("playwright");
    const browser = await webkit.launch();
    try {
      const page = await browser.newPage();
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      const html = readFileSync(join(packageRoot, "probe", "page", "probe.html"), "utf8");
      await page.goto("data:text/html;charset=utf-8;base64," + Buffer.from(html).toString("base64"));
      await page.waitForFunction(() => (window as any).onecProbe?.isComplete(), null, { timeout: 10_000 });
      const report = JSON.parse(await page.evaluate(() => (window as any).onecProbe.getReport()));
      assert.deepEqual(errors, []);
      // The 1C fixture was produced by the same page: the WebKit run must cover the same features.
      assert.deepEqual(Object.keys(report.results).sort(), Object.keys(fixture.pageQuirks!.results).sort());
    } finally {
      await browser.close();
    }
  });
});
