/**
 * The result envelope (SSSF-derived): the agent ends its final message with a fenced block
 *
 *   ```factory-result
 *   { "issue": "...", "outcome": "done", "commit": "abc123", "filesChanged": [...], "checks": [...], "question": null }
 *   ```
 *
 * It is a claim. The verifier checks every part of it against git and the files.
 */
export type Envelope = {
  issue: string;
  outcome: "done" | "escalated";
  commit: string | null;
  filesChanged: string[];
  checks: { command: string; passed: boolean }[];
  question: string | null;
};

export type EnvelopeResult = { ok: true; envelope: Envelope } | { ok: false; error: string };

const BLOCK = /```factory-result[ \t]*\r?\n([\s\S]*?)\r?\n```/g;

/** Parse the last factory-result block in `text`. */
export function parseEnvelope(text: string): EnvelopeResult {
  const blocks = [...text.matchAll(BLOCK)];
  if (blocks.length === 0) return { ok: false, error: "the final message has no ```factory-result block" };
  const body = blocks.at(-1)![1]!;
  let raw: any;
  try {
    raw = JSON.parse(body);
  } catch (e) {
    return { ok: false, error: `the factory-result block is not valid JSON: ${(e as Error).message}` };
  }
  const problems: string[] = [];
  if (typeof raw?.issue !== "string" || raw.issue === "") problems.push("issue must be the issue's path");
  if (raw?.outcome !== "done" && raw?.outcome !== "escalated") problems.push('outcome must be "done" or "escalated"');
  if (raw?.commit !== null && typeof raw?.commit !== "string") problems.push("commit must be a sha or null");
  if (!Array.isArray(raw?.filesChanged) || !raw.filesChanged.every((f: unknown) => typeof f === "string")) {
    problems.push("filesChanged must be an array of paths");
  }
  const checks = raw?.checks ?? [];
  if (!Array.isArray(checks) || !checks.every((c: any) => typeof c?.command === "string" && typeof c?.passed === "boolean")) {
    problems.push("checks must be an array of { command, passed }");
  }
  if (raw?.question !== undefined && raw?.question !== null && typeof raw?.question !== "string") {
    problems.push("question must be a string or null");
  }
  if (problems.length) return { ok: false, error: `the factory-result block is incomplete: ${problems.join("; ")}` };
  return {
    ok: true,
    envelope: {
      issue: raw.issue,
      outcome: raw.outcome,
      commit: raw.commit,
      filesChanged: raw.filesChanged,
      checks,
      question: raw.question ?? null,
    },
  };
}
