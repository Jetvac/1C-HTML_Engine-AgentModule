import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { loadProfile, packageRoot } from "../src/data.js";
import { loadScenario } from "../src/emulator/scenario.js";
import { TestData } from "../src/emulator/testdata.js";
import { findPlatform } from "../src/probe/build.js";
import { verifyModule } from "../src/verify/build.js";
import { buildReport, convertSteps, instrument, prepareJob, verifyPage } from "../src/verify/index.js";

const script = readFileSync(join(packageRoot, "probe", "verify", "instrument.js"), "utf8");
const bridgeHtml = readFileSync(join(packageRoot, "fixtures", "host", "bridge.html"), "utf8");

describe("verify: job", () => {
  it("puts the instrumentation first, after a doctype if there is one", () => {
    assert.ok(instrument("<html><p>x</p></html>", "S").startsWith("<script>S</script><html>"));
    assert.ok(instrument("<!DOCTYPE html>\n<html></html>", "S").startsWith("<!DOCTYPE html><script>S</script>\n<html>"));
    assert.ok(instrument("<!-- c --><!doctype html><html></html>", "S").startsWith("<!-- c --><!doctype html><script>S</script>"));
  });

  it("the instrumentation can't turn a fragment into HTML", () => {
    // 1C shows the string as HTML only if it contains "<html"; anything else is loaded as a URL.
    assert.ok(!/<html/i.test(script));
  });

  it("converts scenario steps for the 1C form", async () => {
    const documents: Record<string, string> = {};
    const data = await TestData.load({ rows: [{ id: 1 }] });
    const steps = await convertSteps(
      [
        { call: "app.render", args: [{ $json: "rows", count: 2 }, null, { $undefined: true }, "$x"], as: "r" },
        { setValue: { id: "q", value: "$payload" } },
        { replaceDocument: { html: "<html><p>2</p></html>" } },
        { fill: "abc", into: "#q" },
        { press: "Enter" },
        { resize: "400x600" },
      ],
      { data, documents, script: "S" },
    );
    assert.deepEqual(steps[0]!.args, ['[{"id":1},{"id":1,"_copy":1}]', { $null: true }, { $undefined: true }, "$x"]);
    assert.equal(steps[0]!.as, "r");
    assert.deepEqual({ ...steps[1], label: undefined }, { kind: "setProperty", id: "q", property: "value", value: "$payload", label: undefined });
    assert.equal(steps[2]!.kind, "replaceDocument");
    assert.equal(documents[String(steps[2]!.doc)], "<script>S</script><html><p>2</p></html>");
    assert.deepEqual([steps[3]!.kind, steps[3]!.action, steps[3]!.selector, steps[3]!.value], ["page", "fill", "#q", "abc"]);
    assert.deepEqual([steps[4]!.action, steps[4]!.selector], ["press", ""]);
    assert.equal(steps[5]!.kind, "skip");
  });

  it("refuses call names it can't evaluate safely", async () => {
    const data = await TestData.load({});
    await assert.rejects(convertSteps([{ call: "app.x(1); y" }], { data, documents: {}, script: "S" }), /dotted name/);
  });

  it("builds a job: vars with $, onClick delay as a wait, viewport", async () => {
    const job = await prepareJob({
      html: bridgeHtml,
      profile: loadProfile(),
      scenario: loadScenario(join(packageRoot, "fixtures", "host", "bridge.scenario.json")),
      vars: { n: null },
      viewport: "480x600",
    });
    assert.deepEqual(job.viewport, { width: 480, height: 600 });
    assert.deepEqual(job.vars, { $n: { $null: true } });
    assert.deepEqual(job.handledActions, ["save", "open"]);
    assert.equal(job.onClick.save![0]!.kind, "wait");
    assert.ok(job.html.startsWith("<script>"));
  });
});

describe("verify: report from a real 1C run (8.3.27 thin client)", () => {
  it("turns result.json into issues", async () => {
    const raw = JSON.parse(readFileSync(join(packageRoot, "fixtures", "verify", "bridge-result.json"), "utf8"));
    const job = await prepareJob({
      html: bridgeHtml,
      profile: loadProfile(),
      scenario: loadScenario(join(packageRoot, "fixtures", "host", "bridge.scenario.json")),
    });
    const r = buildReport(raw, [], {
      html: bridgeHtml,
      profile: loadProfile(),
      platformExe: "1cv8t.exe",
      durationMs: 9000,
      viewport: job.viewport,
      documents: { main: job.html, ...job.documents },
    });
    const ids = r.issues.map((i) => i.id);
    assert.equal(r.evidence, "measured");
    assert.equal(r.platform.version, "8.3.27.1508");
    assert.ok(ids.includes("run.callMissingFunction"), ids.join());
    assert.ok(ids.includes("run.hostMissingNode"), ids.join());
    // The demo replaces the page with the same file: in 1C that reloads nothing, and the form doesn't wait for it.
    assert.ok(ids.includes("run.sameHtmlNoReload"), ids.join());
    assert.ok(!ids.includes("verify.noDocumentComplete"), ids.join());
    assert.equal(r.host.generations, 1);
    const echo = r.host.trace.filter((e) => e.type === "call" && e.name === "app.echo").map((e) => e.value);
    assert.deepEqual(echo, ["undefined", "number:0"]);
    assert.equal(r.document?.compatMode, "BackCompat");
    assert.ok(!JSON.stringify(r).includes("Users"), "no local paths");
  });
});

describe("verify: processor", () => {
  it("the form module has the shared helpers and no markers", () => {
    const m = verifyModule();
    assert.ok(!m.includes("@@"));
    assert.ok(m.includes("Функция ВJSON(Значение)"));
    assert.ok(m.includes("Процедура ПолеHTMLПриНажатии(Элемент, ДанныеСобытия, СтандартнаяОбработка)"));
    const opens = (m.match(/^#Область/gm) ?? []).length;
    const closes = (m.match(/^#КонецОбласти/gm) ?? []).length;
    assert.equal(opens, closes, "#Область / #КонецОбласти balance");
  });

  // Opens a 1C window: only with ONEC_HTML_VERIFY_1C=1 and 1C:Enterprise installed.
  it("runs a page in real 1C", { skip: !(process.env.ONEC_HTML_VERIFY_1C === "1" && findPlatform()), timeout: 180_000 }, async () => {
    const r = await verifyPage({
      html: '<html><body><p id="m">x</p><script>window.app={f:function(a){return "got "+a;}};console.log("hi");</script></body></html>',
      profile: loadProfile(),
      scenario: { steps: [{ call: "app.f", args: ["1"] }, { replaceDocument: { html: "<p>fragment</p>" } }] },
    });
    const call = r.host.trace.find((e) => e.type === "call");
    assert.equal(call?.value, "got 1");
    assert.deepEqual(r.console.map((c) => c.text), ["hi"]);
    assert.ok(r.issues.some((i) => i.id === "verify.loadedAsUrl"), JSON.stringify(r.issues));
  });

  it("attributes a call right after a replacement in a handler to the old document", { skip: !(process.env.ONEC_HTML_VERIFY_1C === "1" && findPlatform()), timeout: 180_000 }, async () => {
    const page = (n: number) => `<html><body><a href="#" id="go" data-action="go">go</a><script>window.app={v:function(){return "${n}";}};</script></body></html>`;
    const r = await verifyPage({
      html: page(1),
      profile: loadProfile(),
      scenario: {
        onDocumentComplete: { steps: [{ call: "app.v" }] },
        onClick: { go: { steps: [{ replaceDocument: { html: page(2) } }, { call: "app.v" }] } },
        steps: [{ click: "#go" }, { call: "app.v" }, { replaceDocument: { html: page(2) } }],
      },
    });
    const calls = r.host.trace.filter((e) => e.type === "call").map((e) => [e.generation, e.value]);
    assert.deepEqual(calls, [[1, "1"], [1, "1"], [2, "2"], [2, "2"]]);
    const ids = r.issues.map((i) => i.id);
    for (const id of ["run.callBeforeReplace", "run.sameHtmlNoReload"]) assert.ok(ids.includes(id), ids.join());
    for (const id of ["run.staleReaction", "verify.noDocumentComplete"]) assert.ok(!ids.includes(id), ids.join());
    assert.ok(r.durationMs < 60_000);
  });
});

describe("verify: page script (webkit)", () => {
  it("types key by key at the caret, one input event per key", async (t) => {
    const { webkit } = await import("playwright");
    if (!existsSync(webkit.executablePath())) return t.skip("WebKit not installed");
    const browser = await webkit.launch();
    try {
      const page = await browser.newPage();
      await page.setContent(instrument('<html><body><input id="f" value="ABC" maxlength="5"><script>var n = 0; f.addEventListener("input", function () { n++; }); f.addEventListener("keydown", function (e) { if (e.key === "x") e.preventDefault(); });</script></body></html>', script));
      const typed = await page.evaluate(() => {
        const w = window as unknown as { onecVerify: { act(k: string, s: string, v: string): string }; n: number };
        const f = document.getElementById("f") as HTMLInputElement;
        f.focus();
        f.setSelectionRange(1, 1);
        const outcome = w.onecVerify.act("type", "", "1x23");
        return { outcome, value: f.value, inputs: w.n, caret: f.selectionStart };
      });
      // "x" is cancelled by the page; maxlength stops the third digit.
      assert.deepEqual(typed, { outcome: "ok", value: "A12BC", inputs: 2, caret: 3 });
    } finally {
      await browser.close();
    }
  });
});
