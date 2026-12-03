import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { before, describe, it } from "node:test";
import { loadProfile, packageRoot, type Profile } from "../src/data.js";
import { clickPolicy } from "../src/emulator/host.js";
import { runPage, type RunReport } from "../src/emulator/index.js";
import { DEFAULT_HOST_CONFIG, loadScenario, normalizeScenario, type Scenario } from "../src/emulator/scenario.js";

const profile = loadProfile("win-x64-8.3.25.1286-baseline");
const fixture = (name: string) => join(packageRoot, "fixtures", "host", name);
const bridgeHtml = readFileSync(fixture("bridge.html"), "utf8");
const run = (scenario: Scenario, html = bridgeHtml, extra = {}) => runPage({ profile, html, scenario, settleMs: 0, lint: false, ...extra });
const trace = (r: RunReport, type: string) => (r.host.trace as Record<string, any>[]).filter((e) => e.type === type);
const issueIds = (r: RunReport) => r.issues.map((i) => i.id);
/** 1C shows a string as HTML only if it contains <html (measured in 8.3.27). */
const doc = (body: string) => (/<html/i.test(body) ? body : `<html><body>${body}</body></html>`);

let webkitInstalled = true;
before(async () => {
  const { webkit } = await import("playwright");
  webkitInstalled = existsSync(webkit.executablePath());
});
const browserIt = (name: string, fn: () => Promise<void>) =>
  it(name, async (t) => {
    if (!webkitInstalled) return t.skip("WebKit not installed (npx playwright install webkit)");
    await fn();
  });

describe("scenario parsing", () => {
  it("rejects unknown keys, options and steps", () => {
    assert.throws(() => normalizeScenario({ nope: 1 }), /Unknown scenario key/);
    assert.throws(() => normalizeScenario({ host: { documentComplete: "later" } }), /documentComplete/);
    assert.throws(() => normalizeScenario({ steps: [{ clik: "#a" }] }), /exactly one action/);
    assert.throws(() => normalizeScenario({ steps: [{ click: "#a", press: "Enter" }] }), /exactly one action/);
  });

  it("resolves file paths relative to the scenario", () => {
    const s = loadScenario(fixture("bridge.scenario.json"));
    const step = s.onClick!.save!.steps.find((x) => "replaceDocument" in x) as { replaceDocument: { file: string } };
    assert.equal(step.replaceDocument.file, fixture("bridge.html"));
  });
});

describe("click policy", () => {
  it("uses profile measurements over host config", () => {
    const measured: Profile = {
      ...profile,
      features: { ...profile.features, "bridge.onClick.elementClick": { status: "pass" }, "bridge.onClick.keyboard": { status: "fail" } },
    };
    assert.deepEqual(clickPolicy(measured, DEFAULT_HOST_CONFIG), { keyboard: "drop", nested: "deliver", script: "deliver" });
    assert.deepEqual(clickPolicy(profile, { ...DEFAULT_HOST_CONFIG, unprovenClicks: "drop" }), { keyboard: "drop", nested: "drop", script: "drop" });
  });
});

describe("mock host (webkit)", { timeout: 180_000 }, () => {
  browserIt("bridge round trip", async () => {
    const r = await runPage({ profile, html: bridgeHtml, file: fixture("bridge.html"), scenario: loadScenario(fixture("bridge.scenario.json")), settleMs: 0 });
    const calls = trace(r, "call").map((c) => [c.generation, c.name, c.outcome, c.value ?? null]);
    assert.deepEqual(calls, [
      [1, "app.render", "ok", "rendered:1"],
      [1, "app.echo", "ok", "undefined"],
      [1, "app.echo", "ok", "number:0"],
      [1, "app.missing", "missing-function", null],
      [2, "app.focusQty", "ok", "1"],
      [2, "app.render", "ok", "rendered:1"], // fresh window after replacement: page globals reset
    ]);
    const onClick = trace(r, "OnClick").map((e) => [e.action, e.standardProcessing]);
    assert.deepEqual(onClick, [["open", false], [null, true], ["save", false]]);
    const scripted = trace(r, "click").find((c) => c.kind === "script")!;
    assert.equal(scripted.action, "save");
    assert.equal(scripted.delivered, false);
    assert.equal(trace(r, "click").find((c) => c.action === "open")!.nested, true);
    assert.equal(r.host.generations, 2);
    assert.deepEqual(trace(r, "DocumentComplete").map((e) => e.generation), [1, 2]);
    assert.equal(trace(r, "focus").at(-1)!.element.id, "qty");
    for (const id of ["run.callMissingFunction", "run.unprovenClick", "run.hostMissingNode"]) assert.ok(issueIds(r).includes(id), id);
    assert.equal(r.summary.errors, 1);
  });

  browserIt("unhandled-link example: lost document in 8.3.27, plain navigation warning in the baseline", async () => {
    const scenario = loadScenario(fixture("unhandled-link.scenario.json"));
    const measured = await runPage({ profile: loadProfile("win-x86-8.3.27.1508-thin"), html: bridgeHtml, file: fixture("bridge.html"), scenario, settleMs: 0, lint: false });
    assert.ok(issueIds(measured).includes("run.documentLost"));
    const baseline = await runPage({ profile, html: bridgeHtml, file: fixture("bridge.html"), scenario, settleMs: 0, lint: false });
    assert.ok(issueIds(baseline).includes("run.unhandledAction"));
    assert.ok(!issueIds(baseline).includes("run.documentLost"));
  });

  browserIt("DocumentComplete runs after load by default; none disables it", async () => {
    const html = '<script>window.ready = "inline";</script>';
    const r = await run({ onDocumentComplete: { steps: [{ call: "String", args: ["x"] }] } }, html);
    const types = (r.host.trace as { type: string }[]).map((e) => e.type);
    assert.ok(types.indexOf("load") >= 0 && types.indexOf("load") < types.indexOf("DocumentComplete"), types.join(","));
    assert.equal(trace(r, "call").length, 1);
    const none = await run({ host: { documentComplete: "none" }, onDocumentComplete: { steps: [{ call: "String" }] } }, html);
    assert.equal(trace(none, "DocumentComplete").length, 0);
    assert.equal(trace(none, "call").length, 0);
  });

  browserIt("delivers scripted clicks when configured, and recognises keyboard activation", async () => {
    const r = await run({ host: { scriptClicks: "deliver" }, steps: [{ click: "#auto" }, { press: "Enter", on: "#open" }] });
    const clicks = trace(r, "click").map((c) => [c.kind, c.action, c.delivered]);
    assert.deepEqual(clicks, [
      ["pointer", null, true],
      ["script", "save", true],
      ["keyboard", "open", true],
    ]);
  });

  browserIt("document-write replacement keeps capturing clicks", async () => {
    const r = await run({
      host: { replace: "document-write" },
      steps: [{ replaceDocument: { html: bridgeHtml } }, { click: "#open" }],
    });
    assert.equal(r.host.generations, 2);
    assert.equal(trace(r, "OnClick").length, 1);
    assert.equal(trace(r, "OnClick")[0]!.generation, 2);
  });

  browserIt("flags a reaction that lands after the document was replaced", async () => {
    const r = await run({
      onClick: { open: { delayMs: 150, steps: [{ setInnerHTML: { id: "list", html: "late" } }] } },
      steps: [{ click: "#open", async: true }, { replaceDocument: { html: bridgeHtml } }, { wait: 300 }],
    });
    assert.ok(issueIds(r).includes("run.staleReaction"), JSON.stringify(r.issues));
  });

  browserIt("host DOM writes and lookups", async () => {
    const r = await run({
      steps: [
        { setInnerHTML: { id: "list", html: "<i>x</i>" } },
        { setClassName: { id: "list", value: "busy" } },
        { setStyleDisplay: { id: "qty", value: "none" } },
        { getElementById: "list" },
        { getElementById: "qty" },
      ],
    });
    const [list, qty] = trace(r, "getElementById");
    assert.equal(list!.className, "busy");
    assert.equal(list!.text, "x");
    assert.equal(qty!.display, "none");
    assert.equal(r.summary.errors + r.summary.warnings, 0, JSON.stringify(r.issues));
  });

  browserIt("works in template mode, including replacement", async () => {
    const r = await run({ steps: [{ replaceDocument: { html: bridgeHtml.replace("(empty)", "second") } }, { getElementById: "list" }] }, bridgeHtml, {
      mode: "template",
      file: fixture("bridge.html"),
    });
    assert.equal(r.host.generations, 2);
    assert.equal(trace(r, "getElementById")[0]!.text, "second");
  });

  browserIt("warns when a page function returns a non-primitive", async () => {
    const r = await run({ steps: [{ call: "JSON.parse", args: ['{"a":1}'] }] });
    assert.ok(issueIds(r).includes("run.callNonPrimitiveResult"));
  });
});

describe("emulator features from the first agent trial", { timeout: 60_000 }, () => {
  const measured = loadProfile("win-x86-8.3.27.1508-thin");
  const runMeasured = (html: string, scenario: Scenario = {}, extra = {}) => runPage({ profile: measured, html: doc(html), scenario, settleMs: 0, ...extra });

  browserIt("sets the viewport by option and resizes mid-run", async () => {
    const page = '<div id="w"></div><script>window.app = { w: function () { return String(window.innerWidth); } };</script>';
    const r = await runMeasured(page, { steps: [{ call: "app.w", as: "before" }, { resize: "480x700" }, { call: "app.w", as: "after" }] }, { viewport: "900" });
    assert.equal(r.document.viewport.source, "option");
    const calls = trace(r, "call").map((c) => c.value);
    assert.deepEqual(calls, ["900", "480"]);
    assert.equal(r.document.viewport.innerWidth, 480);
  });

  browserIt("scroll, fill and saved values carry state across a replacement", async () => {
    const page = `<div id="list" style="height:100px;overflow:auto"><div style="height:1000px"></div></div><input id="q" value="old">
<script>
window.app = {
  getState: function () { return JSON.stringify({ q: document.getElementById("q").value, top: document.getElementById("list").scrollTop }); },
  restore: function (json) { if (!json) return "none"; var s = JSON.parse(json); document.getElementById("q").value = s.q; document.getElementById("list").scrollTop = s.top; return "ok"; }
};
</script>`;
    const r = await runMeasured(page, {
      vars: { state: "" },
      onDocumentComplete: { steps: [{ call: "app.restore", args: ["$state"] }] },
      steps: [{ fill: "new", into: "#q" }, { scroll: "#list", top: 300 }, { call: "app.getState", as: "state" }, { replaceDocument: { html: doc(page) + "<!-- v2 -->" } }, { snapshot: "after" }],
    });
    assert.deepEqual(r.pageErrors, []);
    const restores = trace(r, "call").filter((c) => c.name === "app.restore").map((c) => c.value);
    assert.deepEqual(restores, ["none", "ok"]);
    const snap = trace(r, "snapshot")[0]!;
    assert.equal(snap.controls.find((c: { id: string }) => c.id === "q").value, "new");
    assert.equal(snap.scroll.containers[0].scrollTop, 300);
  });

  browserIt("warns when a link can't take focus for a key press", async () => {
    const r = await runMeasured('<a data-action="go" id="go">Go</a><a href="#" data-action="ok" id="ok">Ok</a>', { steps: [{ press: "Enter", on: "#go" }] });
    assert.ok(issueIds(r).includes("run.focusNotApplied"));
    const ok = await runMeasured('<a href="#" data-action="ok" id="ok">Ok</a>', { steps: [{ press: "Enter", on: "#ok" }] });
    assert.ok(!issueIds(ok).includes("run.focusNotApplied"));
  });

  browserIt("records lifecycle in page order and DocumentComplete after DOMContentLoaded", async () => {
    const r = await runMeasured("<p>x</p>");
    const order = (r.host.trace as { type: string }[]).map((e) => e.type).filter((t) => ["domcontentloaded", "load", "DocumentComplete"].includes(t));
    assert.equal(order.indexOf("domcontentloaded"), 0);
    assert.ok(order.indexOf("load") > 0);
    assert.equal(trace(r, "DocumentComplete")[0]!.source, "measured");
  });

  browserIt("removes APIs the profile measured as missing, and only notes unsimulated features the page uses", async () => {
    const r = await runMeasured('<script>window.app = { f: function () { return typeof fetch + "," + typeof ResizeObserver; } };</script>', { steps: [{ call: "app.f" }] });
    assert.equal(trace(r, "call")[0]!.value, "undefined,undefined");
    assert.ok(!issueIds(r).includes("run.notSimulated"));
    const table = await runMeasured("<style>@media (max-width: 9999px) { td { display: block } }</style><table><tr><td>a</td><td>b</td></tr></table>");
    const notes = table.issues.filter((i) => i.id === "run.notSimulated");
    assert.deepEqual(notes.map((i) => i.severity), ["warning"]);
  });
});

describe("feedback round 2: keys, attributes, performance, test data", { timeout: 120_000 }, () => {
  const measured = loadProfile("win-x86-8.3.27.1508-thin");
  const runM = (html: string, scenario: Scenario = {}, extra = {}) => runPage({ profile: measured, html: doc(html), scenario, settleMs: 0, ...extra });

  browserIt("keyDown held across a replacement sends a repeat keydown to the new document", async () => {
    const page = `<input id="f"><script>
      document.addEventListener("keydown", function (e) { (window.keys = window.keys || []).push(e.key + (e.repeat ? ":repeat" : "")); });
      window.app = { keys: function () { return (window.keys || []).join(","); } };
    </script>`;
    const r = await runM(page, {
      steps: [{ keyDown: "Enter", on: "#f" }, { replaceDocument: { html: doc(page) + "<!-- v2 -->" } }, { focus: "#f" }, { keyDown: "Enter" }, { keyUp: "Enter" }, { call: "app.keys" }],
    });
    assert.equal(trace(r, "call")[0]!.value, "Enter:repeat");
  });

  browserIt("Tab skips links like the 8.3.27 field, script focus still works, and tabindex is restored", async () => {
    const page = `<input id="i"><a href="#x" id="a1">a</a><a href="#y" id="a2" tabindex="0">b</a><button id="b">c</button><input id="j"><script>
      window.app = { active: function () { return document.activeElement.id; },
        attrs: function () { return [document.getElementById("a1").getAttribute("tabindex"), document.getElementById("a2").getAttribute("tabindex")].join(","); } };
    </script>`;
    const steps: Scenario["steps"] = [{ focus: "#i" }, { press: "Tab" }, { call: "app.active" }, { press: "Tab" }, { call: "app.active" }, { focus: "#a2" }, { call: "app.active" }, { call: "app.attrs" }];
    const values = (r: RunReport) => trace(r, "call").map((c) => c.value);
    const measuredRun = await runM(page, { steps });
    assert.deepEqual(values(measuredRun), ["b", "j", "a2", ",0"]);
    assert.ok(measuredRun.simulation.applied.some((a) => a.kind === "skip-links-in-tab-order"));
    // Profiles that didn't measure it keep WebKit's own order, which stops on links (on Windows only on
    // tabindex="0" links; on Linux on plain links too).
    const baseline = await runPage({ profile, html: doc(page), scenario: { steps }, settleMs: 0, lint: false });
    assert.ok(["a1", "a2"].includes(values(baseline)[0] as string), String(values(baseline)));
    assert.ok(!baseline.simulation.applied.some((a) => a.kind === "skip-links-in-tab-order"));
  });

  browserIt("captures extra attributes at click time and passes them to reactions", async () => {
    const page = `<a href="#" id="go" data-action="go" data-value="7" data-focus-target="qty">Go</a><input id="qty">`;
    const r = await runM(page, {
      host: { captureAttributes: ["data-value", "data-focus-target"] },
      onClick: { go: { steps: [{ setValue: { id: "qty", value: "$attr.data-value" } }] } },
      steps: [{ click: "#go" }, { getElementById: "qty" }],
    });
    assert.deepEqual(trace(r, "OnClick")[0]!.attributes, { "data-value": "7", "data-focus-target": "qty" });
    assert.equal(trace(r, "getElementById")[0]!.value, "7");
  });

  browserIt("times calls and reports slow calls and main-thread stalls", async () => {
    const page = `<script>window.app = { busy: function (ms) { var t = Date.now(); while (Date.now() - t < ms) {} return "done"; } };</script>`;
    const r = await runM(page, { steps: [{ call: "app.busy", args: [400] }, { wait: 120 }] }, { slowMs: 200 });
    assert.ok(r.performance.calls[0]!.scriptMs >= 350);
    assert.ok(r.performance.longestStallMs >= 300, JSON.stringify(r.performance.stalls));
    assert.ok(issueIds(r).includes("run.slowCall"));
    assert.ok(issueIds(r).includes("run.mainThreadStall"));
    assert.equal(r.performance.loads[0]!.generation, 1);
    assert.ok(r.performance.loads[0]!.domContentLoadedMs !== undefined);
  });

  browserIt("feeds test data by count from a JSON array and from a generator module", async () => {
    const page = `<script>window.app = { n: function (json) { var d = JSON.parse(json); return d.length + ":" + (d[d.length - 1]._copy || 0); } };</script>`;
    const dir = join(packageRoot, "fixtures", "host");
    const r = await runM(page, {
      data: { rows: [{ a: 1 }, { a: 2 }], gen: join(dir, "rows.mjs") },
      vars: { count: 5 },
      steps: [{ call: "app.n", args: [{ $json: "rows", count: "$count" }] }, { call: "app.n", args: [{ $json: "gen", count: 3 }] }],
    });
    assert.deepEqual(trace(r, "call").map((c) => c.value), ["5:2", "3:0"]);
  });
});

describe("preview", { timeout: 60_000 }, () => {
  browserIt("reloads the document when the file changes and logs host events", async () => {
    const { mkdtempSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const dir = mkdtempSync(join(tmpdir(), "onec-preview-test-"));
    const file = join(dir, "p.html");
    writeFileSync(file, "<html><p>one</p></html>");
    const lines: string[] = [];
    let finish!: () => void;
    const until = new Promise<void>((ok) => (finish = ok));
    const done = runPage({
      profile: loadProfile(),
      html: "<html><p>one</p></html>",
      file,
      settleMs: 0,
      preview: {
        headless: true,
        stdin: false,
        until,
        log: (line) => {
          lines.push(line);
          if (line.startsWith("Watching")) setTimeout(() => writeFileSync(file, "<html><p>two</p></html>"), 100);
          if (line.includes("DocumentComplete") && lines.some((l) => l.startsWith("File changed"))) finish();
        },
      },
    });
    const r = await done;
    assert.equal(r.host.generations, 2, lines.join("\n"));
    assert.ok(lines.some((l) => l.startsWith("File changed: lint 0 error(s)")));
  });
});

describe("field rules measured with verify (8.3.27)", { timeout: 60_000 }, () => {
  const measured = loadProfile("win-x86-8.3.27.1508-thin");
  const runM = (html: string, scenario: Scenario = {}) => runPage({ profile: measured, html, scenario, settleMs: 0, lint: false });
  const page = (n: number) => `<html><body><input id="q"><script>window.app = { n: function () { return "${n}"; } };</script></body></html>`;

  browserIt("a string without <html loads as a URL (error page), with DocumentComplete", async () => {
    const r = await runM('<!doctype html><p id="x">x</p><script>window.app = { n: function () { return "1"; } };</script>', {
      onDocumentComplete: { steps: [{ call: "app.n" }] },
    });
    assert.ok(issueIds(r).includes("run.loadedAsUrl"));
    assert.equal(trace(r, "load-document")[0]!.loadedAsUrl, true);
    assert.equal(trace(r, "DocumentComplete").length, 1);
    assert.equal(trace(r, "call")[0]!.outcome, "missing-function");
    // The baseline profile hasn't measured it: shown as HTML.
    const baseline = await runPage({ profile, html: "<p>x</p>", settleMs: 0, lint: false });
    assert.ok(!issueIds(baseline).includes("run.loadedAsUrl"));
  });

  browserIt("the same string again reloads nothing and keeps page state", async () => {
    const r = await runM(page(1), {
      onDocumentComplete: { steps: [{ call: "app.n" }] },
      steps: [{ fill: "typed", into: "#q" }, { replaceDocument: { html: page(1) } }, { snapshot: "after" }],
    });
    assert.ok(issueIds(r).includes("run.sameHtmlNoReload"));
    assert.equal(r.host.generations, 1);
    assert.equal(trace(r, "DocumentComplete").length, 1);
    assert.equal(trace(r, "snapshot")[0]!.controls.find((c: { id: string }) => c.id === "q").value, "typed");
    const forced = await runM(page(1), { host: { sameHtml: "reload" }, steps: [{ replaceDocument: { html: page(1) } }] });
    assert.equal(forced.host.generations, 2);
  });

  browserIt("a replacement inside a handler loads after it returns; calls before that reach the old document", async () => {
    const html = page(1).replace("<input", '<a href="#" id="go" data-action="go">go</a><input');
    const next = html.replace('return "1"', 'return "2"');
    const r = await runM(html, {
      onClick: { go: { steps: [{ replaceDocument: { html: next } }, { call: "app.n" }] } },
      onDocumentComplete: { steps: [{ call: "app.n" }] },
      steps: [{ click: "#go" }],
    });
    const calls = trace(r, "call").map((c) => [c.generation, c.value]);
    assert.deepEqual(calls, [[1, "1"], [1, "1"], [2, "2"]]);
    assert.ok(issueIds(r).includes("run.callBeforeReplace"));
    const immediate = await runM(html, { host: { replaceTiming: "immediate" }, onClick: { go: { steps: [{ replaceDocument: { html: next } }, { call: "app.n" }] } }, steps: [{ click: "#go" }] });
    assert.deepEqual(trace(immediate, "call").map((c) => c.value), ["2"]);
    assert.ok(!issueIds(immediate).includes("run.callBeforeReplace"));
  });
});
