#!/usr/bin/env node
// A fake agent that acts on the target like /issue-loop would, so verification can be tested.
// FAKE_ACT (first run) / FAKE_ACT_RESUME (when started with --resume) choose what it does:
//   complete      set the issue done, add a file, commit both, report them truthfully
//   lie           like complete, but the report claims a file it never touched
//   lie-dirty     like lie, and leaves an uncommitted file behind
//   no-envelope   like complete, but the final message has no factory-result block
//   claim-only    change nothing, report done
//   escalate      set the issue to needs-info, add a question under Comments, commit, report escalated
//   escalate-sloppy  set needs-info but commit nothing and add no question
//   tidy          commit whatever is uncommitted, then report the work since the first run truthfully
// FAKE_ISSUE: the issue path; unset, the first *.md path in the prompt. FAKE_STATE: a file where the first run records HEAD.
// FAKE_ACT_BY_ISSUE: JSON {"<issue path>": "<act>"} overriding FAKE_ACT for those issues (draining several).
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";

const argv = process.argv.slice(2);
const resume = argv.includes("--resume");
const sid = argv[argv.indexOf(resume ? "--resume" : "--session-id") + 1];
const issue = process.env.FAKE_ISSUE ?? /(\S+\.md)\b/.exec(argv[argv.indexOf("-p") + 1] ?? "")?.[1];
const act = (resume ? undefined : JSON.parse(process.env.FAKE_ACT_BY_ISSUE ?? "{}")[issue]) ?? (resume ? process.env.FAKE_ACT_RESUME : process.env.FAKE_ACT);
const state = process.env.FAKE_STATE;
const g = (...a) => execFileSync("git", a, { encoding: "utf8" }).trim();
const out = (o) => process.stdout.write(JSON.stringify({ session_id: sid, ...o }) + "\n");

if (!resume && state) writeFileSync(state, g("rev-parse", "HEAD"));
const base = state && existsSync(state) ? readFileSync(state, "utf8") : g("rev-parse", "HEAD");

const setStatus = (s) => writeFileSync(issue, readFileSync(issue, "utf8").replace(/^Status: .*$/m, `Status: ${s}`));
const commit = (msg, ...files) => {
  g("add", ...files);
  // Doing the same work twice (a correction) leaves nothing new to commit.
  if (g("diff", "--cached", "--name-only")) g("commit", "-qm", msg);
  return g("rev-parse", "--short", "HEAD");
};
const work = () => {
  mkdirSync("src", { recursive: true });
  writeFileSync("src/feature.txt", `work for ${issue}\n`);
  setStatus("done (2026-10-07)");
  return commit("feat: fake work", "src/feature.txt", issue);
};
const envelope = (o) => "Finished.\n\n```factory-result\n" + JSON.stringify({ issue, checks: [], question: null, ...o }) + "\n```\n";
const sinceBase = () => g("diff", "--name-only", `${base}..HEAD`).split("\n").filter(Boolean);

out({ type: "system", subtype: "init", model: "fake", permissionMode: "default" });
let text;
switch (act) {
  case "complete": {
    const sha = work();
    text = envelope({ outcome: "done", commit: sha, filesChanged: sinceBase() });
    break;
  }
  case "lie":
  case "lie-dirty": {
    const sha = work();
    if (act === "lie-dirty") writeFileSync("notes-left-behind.txt", "wip\n");
    text = envelope({ outcome: "done", commit: sha, filesChanged: [...sinceBase(), "src/ghost.ts"] });
    break;
  }
  case "no-envelope":
    work();
    text = "All done, everything works.";
    break;
  case "claim-only":
    text = envelope({ outcome: "done", commit: null, filesChanged: [] });
    break;
  case "escalate": {
    setStatus("needs-info");
    writeFileSync(issue, readFileSync(issue, "utf8").trimEnd() + "\n\n## Comments\n\n2026-10-07 — Which table should this use?\n");
    commit("chore(backlog): escalate", issue);
    text = envelope({ outcome: "escalated", commit: null, filesChanged: [issue], question: "Which table should this use?" });
    break;
  }
  case "escalate-sloppy":
    setStatus("needs-info");
    text = envelope({ outcome: "escalated", commit: null, filesChanged: [], question: "?" });
    break;
  case "tidy": {
    if (g("status", "--porcelain")) {
      g("add", "-A");
      g("commit", "-qm", "chore: tidy");
    }
    const changed = sinceBase();
    const st = /^Status: (\S+)/m.exec(readFileSync(issue, "utf8"))?.[1];
    text = envelope({ outcome: st === "needs-info" ? "escalated" : "done", commit: null, filesChanged: changed, question: st === "needs-info" ? "?" : null });
    break;
  }
  default:
    text = `unknown FAKE_ACT ${act}`;
}
out({ type: "assistant", message: { content: [{ type: "text", text }] } });
out({ type: "result", subtype: "success", is_error: false, num_turns: 3, total_cost_usd: 0.1, duration_ms: 10, result: text });
