import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { DEFAULT_PROFILE, loadProfile, packageRoot } from "../src/data.js";
import { buildDocs, renderStatusBlock } from "../src/docs.js";
import { createServer } from "../src/mcp.js";

describe("docs", () => {
  it("generated docs in the repository are current (run: onec-html docs build)", () => {
    const r = buildDocs({ write: false });
    assert.deepEqual(r.changed, []);
    assert.deepEqual(r.orphaned, []);
  });

  it("status block lists failing features with their fallback", () => {
    const block = renderStatusBlock(loadProfile(DEFAULT_PROFILE), undefined, "../../");
    assert.match(block, /`storage\.localStorage` — localStorage\. Instead: Keep state in the form/);
    assert.match(block, /\]\(\.\.\/\.\.\/profiles\/win-x86-8\.3\.27\.1508-thin\.json\)/);
    assert.ok(!block.includes("`js-api.querySelector`"), "passing features are not listed");
  });
});

describe("mcp server", { timeout: 60_000 }, () => {
  const client = new Client({ name: "test", version: "0" });
  before(async () => {
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createServer().connect(a);
    await client.connect(b);
  });
  after(() => client.close());

  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { content: { type: string; text?: string }[]; isError?: boolean };
    return { ...r, json: () => JSON.parse(r.content[0]!.text!) };
  };

  it("sends instructions whose first 512 characters stand alone", () => {
    const text = client.getInstructions() ?? "";
    const end = text.indexOf("\n\n");
    assert.ok(end > 0 && end <= 512, `first paragraph is ${end} characters`);
    const head = text.slice(0, end);
    assert.match(head, /HTML Document Field/);
    assert.match(head, /get_rules/);
    assert.match(head, /lint_html/);
    assert.match(head, /localStorage/);
  });

  it("lists the tools", async () => {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), ["get_rules", "lint_html", "list_profiles", "preview_page", "run_page", "show_profile", "verify_page"]);
  });

  it("lints inline html against the default profile", async () => {
    const r = await call("lint_html", { html: "<script>var a = b?.c; localStorage.x = 1;</script>" });
    const report = r.json();
    assert.equal(report.profile.id, DEFAULT_PROFILE);
    assert.ok(report.summary.errors >= 1);
  });

  it("lints a file", async () => {
    const report = (await call("lint_html", { path: join(packageRoot, "fixtures", "lint", "clean.html") })).json();
    assert.equal(report.summary.errors, 0);
  });

  it("reports bad arguments as tool errors", async () => {
    assert.equal((await call("lint_html", {})).isError, true);
    assert.equal((await call("show_profile", { profile: "nope" })).isError, true);
  });

  it("filters a profile", async () => {
    const p = (await call("show_profile", { status: ["degraded"] })).json();
    assert.deepEqual(p.features.map((f: { id: string }) => f.id), ["html.input.date"]);
    const t = (await call("show_profile", { feature: "css.table" })).json();
    assert.ok(t.features.every((f: { id: string }) => f.id.startsWith("css.table")));
  });

  it("returns the rules", async () => {
    const r = await call("get_rules");
    assert.match(r.content[0]!.text!, /^# AGENTS\.md/);
  });

  it("sweeps a data size", async (t) => {
    const { webkit } = await import("playwright");
    if (!existsSync(webkit.executablePath())) return t.skip("WebKit not installed");
    const r = await call("run_page", {
      html: '<div id="l"></div><script>window.app = { render: function (j) { var d = JSON.parse(j); document.getElementById("l").textContent = d.length; return String(d.length); } };</script>',
      data: { rows: [{ a: 1 }] },
      scenario: { onDocumentComplete: { steps: [{ call: "app.render", args: [{ $json: "rows", count: "$count" }] }] } },
      sweep: { name: "count", values: [10, 100] },
    });
    assert.equal(r.isError, undefined, r.content[0]!.text);
    const sweep = r.json();
    assert.deepEqual(sweep.runs.map((x: { value: number }) => x.value), [10, 100]);
    assert.equal(sweep.tool.command, "run --sweep");
  });

  it("runs a page and attaches a screenshot", async (t) => {
    const { webkit } = await import("playwright");
    if (!existsSync(webkit.executablePath())) return t.skip("WebKit not installed");
    const r = await call("run_page", {
      html: '<html><body><a href="#" data-action="go">Go</a><script>window.app = { ping: function () { return "pong"; } };</script></body></html>',
      scenario: { steps: [{ call: "app.ping" }, { click: "a" }] },
      screenshot: true,
    });
    assert.equal(r.isError, undefined, r.content[0]!.text);
    const report = r.json();
    assert.equal(report.evidence, "simulated");
    assert.deepEqual(report.pageErrors, []);
    assert.equal(r.content[1]!.type, "image");
  });
});
