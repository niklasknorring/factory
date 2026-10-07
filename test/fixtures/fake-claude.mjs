#!/usr/bin/env node
// Stands in for `claude -p` in tests: replays a recorded stream-json transcript.
// FAKE_TRANSCRIPT: file to replay. FAKE_DELAY_MS: pause between lines. FAKE_EXIT: exit code.
// FAKE_ARGS_FILE: if set, the received argv and cwd are written there as JSON.
// FAKE_HANG=1: replay all but the result line, then commit one file, leave one uncommitted,
//   start a child `sleep` in the same process group (like a dev server), and never exit.
//   FAKE_PID_FILE receives the child's pid.
// FAKE_TAIL_MS: after the result line, act like a slow Stop hook: print hook events, wait, then exit.
// FAKE_IGNORE_TERM=1: ignore SIGTERM, so only the SIGKILL fallback can end it.
import { execFileSync, spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const { FAKE_TRANSCRIPT, FAKE_DELAY_MS = "0", FAKE_EXIT = "0", FAKE_ARGS_FILE, FAKE_HANG, FAKE_PID_FILE } = process.env;
if (process.env.FAKE_IGNORE_TERM) process.on("SIGTERM", () => {});
if (FAKE_ARGS_FILE) writeFileSync(FAKE_ARGS_FILE, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), session: process.env.FACTORY_SESSION }));
const sidAt = process.argv.findIndex((a) => a === "--session-id" || a === "--resume");
const sid = process.argv[sidAt + 1];
let lines = readFileSync(FAKE_TRANSCRIPT, "utf8").trim().split("\n");
if (FAKE_HANG) lines = lines.filter((l) => !l.includes('"type":"result"'));
for (const line of lines) {
  // Use the session id we were given, as the real CLI does.
  process.stdout.write(line.replaceAll("11111111-1111-4111-8111-111111111111", sid) + "\n");
  if (Number(FAKE_DELAY_MS) > 0) await new Promise((r) => setTimeout(r, Number(FAKE_DELAY_MS)));
}
if (FAKE_HANG) {
  writeFileSync("agent-committed.txt", "kept\n");
  execFileSync("git", ["add", "agent-committed.txt"]);
  execFileSync("git", ["-c", "user.name=fake", "-c", "user.email=fake@example.invalid", "commit", "-qm", "feat: fake agent work"]);
  writeFileSync("agent-wip.txt", "half done\n");
  const child = spawn("sleep", ["60"], { stdio: "ignore" });
  if (FAKE_PID_FILE) writeFileSync(FAKE_PID_FILE, String(child.pid));
  setInterval(() => {}, 1 << 30); // a real handle: an unresolved promise alone lets node exit
  await new Promise(() => {});
}
if (process.env.FAKE_TAIL_MS) {
  const hook = (subtype, extra = {}) =>
    process.stdout.write(JSON.stringify({ type: "system", subtype, hook_id: "stop1", hook_name: "Stop", hook_event: "Stop", session_id: sid, ...extra }) + "\n");
  hook("hook_started");
  await new Promise((r) => setTimeout(r, Number(process.env.FAKE_TAIL_MS)));
  hook("hook_response", { outcome: "success" });
}
process.stderr.write(Number(FAKE_EXIT) === 0 ? "" : "fake failure\n");
process.exit(Number(FAKE_EXIT));
