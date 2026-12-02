#!/usr/bin/env node
// Stands in for a target's dev server in tests.
// PORT: listen there (default: any free port).  FAKE_LISTEN_DELAY_MS: wait before listening.
// FAKE_NO_LISTEN=1: never open a port.  FAKE_PRINT=1: print "Local: http://localhost:<port>/".
// FAKE_EXIT_AFTER_MS + FAKE_EXIT: exit with that code after that long.  FAKE_IGNORE_TERM=1: ignore SIGTERM.
// FAKE_CHILD_PID_FILE: start a `sleep` in the same process group and write its pid there.
// FAKE_ENV_FILE: write the environment the app got there, as JSON.
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";

const e = process.env;
if (e.FAKE_IGNORE_TERM) process.on("SIGTERM", () => {});
if (e.FAKE_ENV_FILE) writeFileSync(e.FAKE_ENV_FILE, JSON.stringify({ env: e, cwd: process.cwd() }));
if (e.FAKE_CHILD_PID_FILE) writeFileSync(e.FAKE_CHILD_PID_FILE, String(spawn("sleep", ["60"], { stdio: "ignore" }).pid));
if (e.FAKE_EXIT_AFTER_MS) setTimeout(() => process.exit(Number(e.FAKE_EXIT ?? "1")), Number(e.FAKE_EXIT_AFTER_MS));
if (e.FAKE_NO_LISTEN) setInterval(() => {}, 1000);
else {
  await new Promise((r) => setTimeout(r, Number(e.FAKE_LISTEN_DELAY_MS ?? "0")));
  const server = createServer((_req, res) => res.end("hello from the app\n"));
  server.listen(Number(e.PORT ?? 0), "127.0.0.1", () => {
    const { port } = server.address();
    console.log(e.FAKE_PRINT ? `  \u001b[32m➜\u001b[0m  Local: http://localhost:${port}/` : "listening");
  });
}
