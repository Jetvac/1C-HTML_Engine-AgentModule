#!/usr/bin/env node
// onec-html command line entry point.
import { run } from "./main.js";

run(process.argv.slice(2)).then((code) => {
  process.exitCode = code;
});
