import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { addAllowedTool, splitCommand, suggestPatterns } from "../src/core/allow.ts";

// The five calls the first real riddarhuset2 run was refused (2026-10-07), verbatim.
const REAL = {
  sedChain: `sed -i '' 's|    "test:entry-key": "tsx scripts/test-entry-key.ts",|    "test:entry-key": "tsx scripts/test-entry-key.ts",\n    "test:annotation-anchor": "tsx scripts/test-annotation-anchor.ts",|' package.json && grep -n annotation package.json && npm run -s test:annotation-anchor; echo exit=$?`,
  heredoc: `cat > scripts/.verify-anchor-tmp.ts <<'EOF'\nimport "dotenv/config";\nimport { prisma } from "@/lib/prisma";\nEOF`,
  eslint: "npx eslint app/_domain/annotation-anchor.ts scripts/test-annotation-anchor.ts && echo clean",
  xargs: "git diff HEAD; git ls-files --others --exclude-standard app/_domain | xargs cat",
  sedStatus: `sed -i '' 's/^Status: ready-for-agent$/Status: done (2026-10-07)/' .scratch/x.md && grep -n "^Status\\|## Comments" .scratch/x.md; tail -3 .scratch/issue-loop/log.md`,
};
const patterns = (cmd: string) => suggestPatterns("Bash", cmd).map((s) => s.pattern);

test("chains are split; read-only parts need nothing; each other part gets its own pattern", () => {
  assert.deepEqual(patterns(REAL.eslint), ["Bash(npx eslint *)"]);
  assert.deepEqual(patterns(REAL.sedChain), ["Bash(sed *)", "Bash(npm run *)"]);
  assert.deepEqual(patterns(REAL.xargs), ["Bash(xargs cat *)"]);
  assert.deepEqual(patterns(REAL.sedStatus), ["Bash(sed *)"]);
});

test("writing a file through the shell gets no pattern, with the reason", () => {
  const [s] = suggestPatterns("Bash", REAL.heredoc);
  assert.equal(s!.pattern, null);
  assert.match((s as any).reason, /Write and Edit tools/);
  assert.equal(suggestPatterns("Bash", "node x.mjs > out.txt")[0]!.pattern, null);
  assert.deepEqual(patterns("node x.mjs 2>&1"), ["Bash(node *)"], "2>&1 is not a file write");
  assert.equal(suggestPatterns("Bash", "echo $(rm -rf /)")[0]!.pattern, null);
});

test("quotes protect separators; unbalanced quotes give up", () => {
  assert.deepEqual(splitCommand(`grep -n "a;b|c" x && npm run gate`)!.map((p) => p.text), [`grep -n "a;b|c" x`, "npm run gate"]);
  assert.equal(splitCommand(`echo "unclosed`), null);
  assert.equal(suggestPatterns("Bash", `echo "unclosed`)[0]!.pattern, null);
});

test("a sub-command narrows the pattern; flags, paths and env assignments don't", () => {
  assert.deepEqual(patterns("npm run test:annotation-anchor"), ["Bash(npm run *)"]);
  assert.deepEqual(patterns("node scripts/x.mjs"), ["Bash(node *)"]);
  assert.deepEqual(patterns("NODE_ENV=test npx tsx scripts/a.ts"), ["Bash(npx tsx *)"]);
  assert.deepEqual(patterns("make"), ["Bash(make *)"]);
  assert.deepEqual(patterns("git status && ls -la"), [], "all read-only");
});

const warning = (cmd: string) => {
  const s = suggestPatterns("Bash", cmd)[0];
  return s && "warning" in s ? s.warning : undefined;
};

test("risky commands come with a warning", () => {
  assert.match(warning("git push origin main")!, /remote/);
  assert.match(warning("rm notes.txt")!, /delete/);
  assert.match(warning("npm i left-pad")!, /network/);
  assert.match(warning(REAL.sedStatus)!, /rewrites files in place/);
  assert.equal(warning("npx tsc --noEmit"), undefined);
});

test("other tools are allowed by name", () => {
  assert.deepEqual(suggestPatterns("WebFetch", "https://example.com"), [{ part: "WebFetch", pattern: "WebFetch" }]);
});

const CONTRACT = readFileSync(join(import.meta.dirname, "fixtures/target/factory.config.json"), "utf8");

test("addAllowedTool appends, is idempotent, and keeps the contract valid", () => {
  const a = addAllowedTool(CONTRACT, "issue", "Bash(npx eslint *)");
  assert.ok(a.ok && a.changed);
  assert.deepEqual(JSON.parse(a.text).loops.issue.allowedTools, ["Bash(npx eslint *)"]);
  const b = addAllowedTool(a.text, "issue", "Bash(npx eslint *)");
  assert.ok(b.ok && !b.changed && b.text === a.text);
});

test("addAllowedTool refuses denied-on-purpose patterns, unknown loops and junk", () => {
  const withDeny = JSON.parse(CONTRACT);
  withDeny.loops.issue.disallowedTools = ["Bash(git push *)"];
  const r = addAllowedTool(JSON.stringify(withDeny), "issue", "Bash(git push *)");
  assert.ok(!r.ok && /disallowedTools on purpose/.test(r.error));
  assert.ok(!addAllowedTool(CONTRACT, "parser", "Bash(ls *)").ok);
  assert.ok(!addAllowedTool(CONTRACT, "issue", "rm -rf /").ok);
  assert.ok(!addAllowedTool(CONTRACT, "issue", "Bash(").ok);
});

test("Copilot denials get Copilot patterns: shell(cmd sub) per part, write, url(host)", () => {
  const copilot = (tool: string, input: string) => suggestPatterns(tool, input, "copilot");
  // The two calls Copilot CLI 1.0.61 refused in the recorded run (multi-agent issue 01).
  assert.deepEqual(copilot("bash", "git add notes.txt && npm --version").map((s) => s.pattern), ["shell(git add)", "shell(npm)"]);
  assert.deepEqual(copilot("create", "/work/target/notes.txt"), [{ part: "/work/target/notes.txt", pattern: "write" }]);
  assert.deepEqual(copilot("web_fetch", "https://docs.example.com/a?b"), [{ part: "https://docs.example.com/a?b", pattern: "url(docs.example.com)" }]);
  assert.deepEqual(copilot("bash", "cd /work/target && npm run gate").map((s) => s.pattern), ["shell(npm run)"], "cd needs nothing");
  const redirect = copilot("bash", "cat a > b");
  assert.ok(redirect[0]?.pattern === null && /redirections/.test(redirect[0].reason));
  assert.equal(copilot("github-mcp-server-search_code", "{}")[0]?.pattern, null);
  const rm = copilot("bash", "rm -rf build")[0];
  assert.ok(rm && rm.pattern !== null && rm.warning);
});

test("addAllowedTool keeps a Copilot loop's syntax: a Claude pattern there is refused", () => {
  const c = JSON.parse(CONTRACT);
  c.loops.issue.agent = "copilot";
  const ok = addAllowedTool(JSON.stringify(c), "issue", "shell(npm run)");
  assert.ok(ok.ok && ok.changed);
  const bad = addAllowedTool(JSON.stringify(c), "issue", "Bash(npm run *)");
  assert.ok(!bad.ok && /Claude Code pattern/.test(bad.error));
});

test("addAllowedTool creates a missing active profile without changing other profiles", () => {
  const c = JSON.parse(CONTRACT);
  c.loops.issue.agent = "copilot";
  c.loops.issue.agentProfiles = { claude: { allowedTools: ["Edit"] } };
  const result = addAllowedTool(JSON.stringify(c), "issue", "write");
  assert.ok(result.ok && result.changed);
  assert.deepEqual(JSON.parse(result.text).loops.issue.agentProfiles, {
    claude: { allowedTools: ["Edit"] },
    copilot: { allowedTools: ["write"] },
  });
  const invalid = addAllowedTool(result.text, "issue", "Bash(npm run *)");
  assert.ok(!invalid.ok && /Claude Code pattern/.test(invalid.error));
});
