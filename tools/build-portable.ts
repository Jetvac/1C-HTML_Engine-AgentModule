// Builds the portable distribution: a folder (and archive) that runs without Node.js or npm.
//
//   onec-html-<os>-<arch>/
//     onec-html(.exe)          Node.js single executable running tools/portable/launcher.cjs
//     app/onec-html.mjs        the CLI, MCP server and emulator bundled into one file
//     app/node_modules/        playwright + playwright-core (loaded from disk, not bundled)
//     app/catalog, profiles, AGENTS.md, docs, probe, skills, fixtures, package.json
//     browsers/webkit-<rev>/   the WebKit build that this Playwright version expects
//     README.txt
//
// Usage: npm run build:portable [-- --out build/portable] [--no-archive]
// Needs Node.js 25.5+ (node --build-sea) on the build machine only. The archive is for the
// platform it is built on; CI builds one per OS.
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { build } from "esbuild";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { values } = parseArgs({
  options: { out: { type: "string" }, "no-archive": { type: "boolean" } },
});

const os = process.platform === "win32" ? "win" : process.platform === "darwin" ? "macos" : process.platform;
const name = `onec-html-${os}-${process.arch}`;
const outRoot = resolve(values.out ?? join(root, "build", "portable"));
const out = join(outRoot, name);
const app = join(out, "app");
const exe = join(out, process.platform === "win32" ? "onec-html.exe" : "onec-html");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { name: string; version: string; description: string };

const step = (text: string) => console.log(`\n== ${text}`);
const sizeOf = (path: string): number => {
  const s = statSync(path);
  if (!s.isDirectory()) return s.size;
  let total = 0;
  for (const entry of readdirSync(path)) total += sizeOf(join(path, entry));
  return total;
};
const mb = (bytes: number) => `${(bytes / 1048576).toFixed(1)} MB`;

rmSync(out, { recursive: true, force: true });
mkdirSync(app, { recursive: true });

step("Bundling the app");
await build({
  entryPoints: [join(root, "src", "main.ts")],
  outfile: join(app, "onec-html.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  external: ["playwright", "playwright-core"],
  // Bundled CommonJS dependencies call require() for Node built-ins.
  banner: { js: 'import { createRequire as __onecCreateRequire } from "node:module"; const require = __onecCreateRequire(import.meta.url);' },
  legalComments: "none",
  logLevel: "warning",
});
console.log(`app/onec-html.mjs ${mb(statSync(join(app, "onec-html.mjs")).size)}`);

step("Copying data files");
for (const item of ["catalog", "profiles", "AGENTS.md", "README.md", "docs", "integrations", "probe", "skills", "fixtures"]) {
  cpSync(join(root, item), join(app, item), { recursive: true });
}
writeFileSync(
  join(app, "package.json"),
  JSON.stringify({ name: pkg.name, version: pkg.version, description: pkg.description, type: "module", private: true }, null, 2) + "\n",
);

step("Copying Playwright");
for (const dep of ["playwright", "playwright-core"]) {
  cpSync(join(root, "node_modules", dep), join(app, "node_modules", dep), { recursive: true });
}
const playwrightCli = join(root, "node_modules", "playwright", "cli.js");

step("Adding WebKit");
// Ask this Playwright where its WebKit build lives; copy it from the local cache or download it.
const dryRun = execFileSync(process.execPath, [playwrightCli, "install", "--dry-run", "webkit"], { encoding: "utf8" });
const location = /playwright webkit v\S+\)\s*\n\s*Install location:\s*(.+)/.exec(dryRun)?.[1]?.trim();
if (!location) throw new Error(`Cannot find the WebKit location in:\n${dryRun}`);
const browsers = join(out, "browsers");
const target = join(browsers, location.split(/[\\/]/).pop()!);
if (existsSync(location)) {
  cpSync(location, target, { recursive: true });
} else {
  const r = spawnSync(process.execPath, [playwrightCli, "install", "webkit"], {
    stdio: "inherit",
    env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: browsers },
  });
  if (r.status !== 0) throw new Error("playwright install webkit failed");
}
console.log(`${relative(out, target)} ${mb(sizeOf(target))}`);

step("Building the executable");
const seaDir = join(outRoot, ".sea");
rmSync(seaDir, { recursive: true, force: true });
mkdirSync(seaDir, { recursive: true });
const seaConfig = join(seaDir, "sea-config.json");
writeFileSync(
  seaConfig,
  JSON.stringify({ main: join(root, "tools", "portable", "launcher.cjs"), output: exe, disableExperimentalSEAWarning: true }, null, 2),
);
const sea = spawnSync(process.execPath, ["--build-sea", seaConfig], { stdio: "inherit" });
if (sea.status !== 0) throw new Error(`node --build-sea failed (needs Node.js 25.5+; this is ${process.version})`);
if (process.platform === "darwin") execFileSync("codesign", ["--sign", "-", "--force", exe], { stdio: "inherit" });
rmSync(seaDir, { recursive: true, force: true });

writeFileSync(join(out, "README.txt"), readme().replace(/\n/g, process.platform === "win32" ? "\r\n" : "\n"));

step("Checking the build");
const check = spawnSync(exe, ["profile", "list"], { encoding: "utf8" });
if (check.status !== 0) throw new Error(`The built executable failed:\n${check.stdout}${check.stderr}`);
console.log(check.stdout.trim());

if (!values["no-archive"]) {
  step("Archiving");
  const archive = join(outRoot, process.platform === "win32" ? `${name}.zip` : `${name}.tar.gz`);
  rmSync(archive, { force: true });
  // Windows ships bsdtar as System32\tar.exe; it writes zip archives (-a picks the format from the name).
  const tar = process.platform === "win32" ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";
  const flags = process.platform === "win32" ? "-a -cf" : "-czf";
  execFileSync(tar, [...flags.split(" "), archive, name], { cwd: outRoot, stdio: "inherit" });
  console.log(`${archive} ${mb(statSync(archive).size)}`);
}
console.log(`\nDone: ${out} (${mb(sizeOf(out))})`);

function readme(): string {
  const bin = process.platform === "win32" ? "onec-html.exe" : "./onec-html";
  return `onec-html ${pkg.version} portable (${os}-${process.arch})
${pkg.description}

Runs as is: Node.js, npm and a separate browser download are not needed.
The WebKit browser used by run and preview is in browsers/.

Rules for agents: app/AGENTS.md. Full documentation: app/README.md and app/docs/.

Commands (run from this folder, or put it on PATH):
  ${bin} lint page.html
  ${bin} run page.html --scenario page.scenario.json
  ${bin} preview page.html
  ${bin} profile list
  ${bin} mcp

MCP server for an agent (use the full path of this folder):
  Claude Code:  claude mcp add onec-html -- "<this folder>${process.platform === "win32" ? "\\" : "/"}${bin.replace("./", "")}" mcp
  JSON config:  { "mcpServers": { "onec-html": { "command": "<full path to ${bin.replace("./", "")}>", "args": ["mcp"] } } }

Other agents (Codex, Cursor, VS Code, Windsurf/Devin): app/docs/agents.md.
Rules for your 1C project: app/integrations/ (AGENTS.md section, Cursor rule).
Skill: copy app/skills/1c-html to .claude/skills/ or .agents/skills/.
`;
}
