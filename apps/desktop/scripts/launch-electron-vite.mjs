#!/usr/bin/env node
// scripts/launch-electron-vite.mjs
//
// Wrapper that clears ELECTRON_RUN_AS_NODE before invoking electron-vite,
// so Electron's main-process require('electron') returns the API module
// instead of the binary path string. Environments (some shells / Codex CLI)
// set ELECTRON_RUN_AS_NODE=1, which silently breaks main-process boot.

import { spawn } from "node:child_process";
import process from "node:process";

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const args = process.argv.slice(2);
if (args.length === 0) {
  console.error("Usage: launch-electron-vite.mjs <electron-vite-args...>");
  process.exit(2);
}

const isWindows = process.platform === "win32";

const child = spawn("npx", ["electron-vite", ...args], {
  stdio: "inherit",
  env,
  shell: isWindows
});

child.on("exit", (code) => process.exit(code ?? 0));
child.on("error", (error) => {
  console.error("[launch-electron-vite] spawn failed:", error);
  process.exit(1);
});
