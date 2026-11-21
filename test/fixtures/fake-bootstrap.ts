// Stands in for the agent in bootstrap tests. It does what the onboard skill would: writes the
// factory's own boilerplate, a backlog and a commit, then reports in claude's stream format.
// FAKE_BOOT: "ok" (default) | "dirty" | "missing-doc" | "approval" | "approval-always" | "approval-uncommitted" | "silent" | "hang".
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { detect } from "../../src/onboard/detect.ts";
import { initTarget } from "../../src/onboard/init.ts";

const out = (o: object) => process.stdout.write(JSON.stringify(o) + "\n");
const sid = process.argv[process.argv.findIndex((a) => a === "--session-id") + 1];
if (process.env.FAKE_ARGS_FILE) writeFileSync(process.env.FAKE_ARGS_FILE, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd() }));
out({ type: "system", subtype: "init", session_id: sid, model: "fake", permissionMode: "acceptEdits" });
out({ type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "onboard init ." } }] }, session_id: sid });

const mode = process.env.FAKE_BOOT ?? "ok";
if (mode === "hang") await new Promise(() => setInterval(() => {}, 1 << 30));
if (mode !== "silent") {
  const r = initTarget(detect(process.cwd()));
  mkdirSync(".scratch/main/issues", { recursive: true });
  if (!existsSync("AGENTS.md")) writeFileSync("AGENTS.md", "# Agents\n");
  if (mode !== "missing-doc" && !existsSync("CLAUDE.md")) writeFileSync("CLAUDE.md", "@AGENTS.md\n");
  writeFileSync(".scratch/main/PRD.md", "# Main\n");
  writeFileSync(".scratch/main/issues/01-first.md", "# First slice\n\nStatus: ready-for-agent\n\nIndependent.\n\n## What\n\nBuild it.\n\n## Acceptance\n\n- `npm test` passes\n");
  const g = (...a: string[]) => execFileSync("git", ["-c", "user.name=fake", "-c", "user.email=fake@example.invalid", ...a], { stdio: "pipe" });
  if (mode === "approval-always" || ((mode === "approval" || mode === "approval-uncommitted") && !process.argv.includes("--resume"))) {
    out({ type: "result", subtype: "success", is_error: false, session_id: sid, total_cost_usd: 0.1, result: "I couldn't commit: git needs approval.", permission_denials: [{ tool_name: "Bash", tool_input: { command: `git -C ${process.cwd()} add AGENTS.md` } }] });
    process.exit(0);
  }
  if (mode === "approval-uncommitted") {
    out({ type: "result", subtype: "success", is_error: false, session_id: sid, total_cost_usd: 0.1, result: "Still uncommitted." });
    process.exit(0);
  }
  g("add", "-A");
  g("commit", "-qm", "chore(factory): bootstrap");
  if (mode === "dirty") writeFileSync("stray.txt", "left behind\n");
  out({ type: "assistant", message: { content: [{ type: "text", text: `Done. Wrote ${r.written.length} files.` }] }, session_id: sid });
  out({ type: "result", subtype: "success", is_error: false, session_id: sid, total_cost_usd: 0.42, num_turns: 3, result: `Bootstrapped. ${r.written.length} files.` });
}
process.exit(mode === "silent" ? 1 : 0);
