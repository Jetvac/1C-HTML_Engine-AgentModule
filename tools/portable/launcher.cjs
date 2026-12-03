// Entry point of the portable onec-html executable (a Node.js single executable application).
// The executable holds only this file. The app, Playwright and the browser are files beside it:
//   onec-html(.exe)  app/onec-html.mjs  app/node_modules/playwright*  browsers/webkit-*
// A single executable cannot import() files from disk, but require() can load them (including the
// ES module bundle, which therefore must not use top-level await).
const { createRequire } = require("node:module");
const { existsSync } = require("node:fs");
const path = require("node:path");

const root = path.dirname(process.execPath);
const load = createRequire(path.join(root, "app", "launcher.cjs"));

process.env.ONEC_HTML_EXE = process.execPath;
const browsers = path.join(root, "browsers");
if (!process.env.PLAYWRIGHT_BROWSERS_PATH && existsSync(browsers)) process.env.PLAYWRIGHT_BROWSERS_PATH = browsers;

const args = process.argv.slice(2);

/** Runs a script as `node <script> ...` would; Playwright forks helpers through process.execPath. */
function runScript(script, rest) {
  process.argv = [process.execPath, script, ...rest];
  load(script);
}

if (args[0] === "__playwright") {
  runScript(path.join(path.dirname(load.resolve("playwright/package.json")), "cli.js"), args.slice(1));
} else if (args[0] && /\.[cm]?js$/.test(args[0]) && existsSync(args[0])) {
  runScript(path.resolve(args[0]), args.slice(1));
} else {
  load("./onec-html.mjs")
    .run(args)
    .then(
      (code) => {
        process.exitCode = code;
      },
      (err) => {
        console.error(err);
        process.exitCode = 2;
      },
    );
}
