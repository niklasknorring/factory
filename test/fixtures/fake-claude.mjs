#!/usr/bin/env node
// Stands in for `claude -p` in tests: replays a recorded stream-json transcript.
// FAKE_TRANSCRIPT: file to replay. FAKE_DELAY_MS: pause between lines. FAKE_EXIT: exit code.
// FAKE_ARGS_FILE: if set, the received argv and cwd are written there as JSON.
import { readFileSync, writeFileSync } from "node:fs";

const { FAKE_TRANSCRIPT, FAKE_DELAY_MS = "0", FAKE_EXIT = "0", FAKE_ARGS_FILE } = process.env;
if (FAKE_ARGS_FILE) writeFileSync(FAKE_ARGS_FILE, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd() }));
const sid = process.argv[process.argv.indexOf("--session-id") + 1];
const lines = readFileSync(FAKE_TRANSCRIPT, "utf8").trim().split("\n");
for (const line of lines) {
  // Use the session id we were given, as the real CLI does.
  process.stdout.write(line.replaceAll("11111111-1111-4111-8111-111111111111", sid) + "\n");
  if (Number(FAKE_DELAY_MS) > 0) await new Promise((r) => setTimeout(r, Number(FAKE_DELAY_MS)));
}
process.stderr.write(Number(FAKE_EXIT) === 0 ? "" : "fake failure\n");
process.exit(Number(FAKE_EXIT));
