import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { before, describe, it } from "node:test";
import { loadProfile, packageRoot } from "../src/data.js";
import { runPage, type RunOptions } from "../src/emulator/index.js";
import { planSimulation } from "../src/emulator/simulation.js";

const profile = loadProfile("win-x64-8.3.25.1286-baseline");
const fixture = (name: string) => join(packageRoot, "fixtures", "run", name);
const run = (html: string, extra: Partial<RunOptions> = {}) => runPage({ profile, html, settleMs: 0, ...extra });
const logs = (r: Awaited<ReturnType<typeof runPage>>) => r.console.filter((c) => c.type === "log").map((c) => c.text);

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

describe("simulation plan", () => {
  it("derives simulations from the profile and lists unsimulated failures", () => {
    const plan = planSimulation(profile);
    assert.deepEqual(plan.applied.map((a) => a.featureId).sort(), ["html.input.date", "legacy.attachEvent", "storage.localStorage", "storage.sessionStorage"]);
    assert.ok(plan.notSimulated.includes("css.table.cellDisplayBlock"));
    assert.doesNotThrow(() => new Function(plan.script), "init script must be valid JS");
  });
});

describe("runPage (webkit)", { timeout: 120_000 }, () => {
  browserIt("applies the profile's simulations in generated mode", async () => {
    const r = await run(readFileSync(fixture("simulation.html"), "utf8"), { file: fixture("simulation.html") });
    assert.equal(r.evidence, "simulated");
    assert.deepEqual(JSON.parse(logs(r)[0]!), { localStorage: "SecurityError", dateType: "text", compatMode: "BackCompat", attachEvent: "undefined" });
    assert.deepEqual(r.document.viewport, { innerWidth: 641, innerHeight: 759, devicePixelRatio: 1, source: "default (641x759; set it with --viewport)" });
    assert.equal(r.document.compatMode, "BackCompat");
    assert.equal(r.document.scrollingElement, "body");
    const types = r.events.map((e) => `${e.type}:${e.featureId}`);
    assert.ok(types.includes("throw-on-access:storage.localStorage"));
    assert.ok(types.includes("downgrade-input-type:html.input.date"));
    assert.equal(r.summary.errors, 0, JSON.stringify(r.issues));
  });

  browserIt("--raw turns the simulation layer off", async () => {
    const r = await run("<script>try { localStorage; } catch (e) {}</script>", { raw: true });
    assert.equal(r.simulation.enabled, false);
    assert.deepEqual(r.simulation.applied, []);
    assert.deepEqual(r.events, []);
  });

  browserIt("downgrades date inputs created by scripts", async () => {
    const r = await run('<body><script>var i = document.createElement("input"); i.type = "date"; document.body.appendChild(i);</script></body>', { settleMs: 50 });
    assert.ok(r.events.some((e) => e.type === "downgrade-input-type"));
  });

  browserIt("keeps the doctype and flags a document mode that differs from the profile", async () => {
    const r = await run("<!doctype html><p>x</p>");
    assert.equal(r.document.compatMode, "CSS1Compat");
    assert.ok(r.issues.some((i) => i.id === "run.compatModeDiffers"));
  });

  browserIt("template mode serves relative assets; generated mode has no base URL", async () => {
    const html = readFileSync(fixture("assets.html"), "utf8");
    const template = await run(html, { file: fixture("assets.html"), mode: "template" });
    assert.ok(logs(template).includes("box-width:123"), JSON.stringify(template.console));
    const generated = await run(html, { file: fixture("assets.html"), mode: "generated" });
    assert.ok(!logs(generated).includes("box-width:123"));
  });

  browserIt("blocks requests to other hosts", async () => {
    const r = await run(readFileSync(fixture("assets.html"), "utf8"), { file: fixture("assets.html"), mode: "template" });
    assert.deepEqual(r.network.blocked, ["https://example.invalid/logo.png"]);
    assert.ok(r.issues.some((i) => i.id === "run.networkBlocked"));
  });

  browserIt("reports uncaught errors and horizontal overflow", async () => {
    const r = await run('<div style="width: 900px">wide</div><script>undefinedFn();</script>');
    assert.ok(r.issues.some((i) => i.id === "run.pageError" && i.severity === "error"));
    assert.ok(r.document.horizontalOverflow);
    assert.ok(r.summary.errors >= 1);
  });
});
