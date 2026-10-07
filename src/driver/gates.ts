import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { LoopSpec, TargetContract } from "../core/contract.ts";
import { parseEnvelope, type Envelope } from "../core/envelope.ts";
import { commentsOf } from "../core/issue-writer.ts";
import type { GateResult } from "../core/runflow.ts";
import { dirtyFiles, git } from "./git.ts";
import { runCommand } from "./shell.ts";

export type VerifyInput = {
  targetPath: string;
  contract: TargetContract;
  loop: LoopSpec;
  issuePath: string;
  headAtStart: string;
  /** The agent's final message. */
  finalText: string;
};

export type Verification = { results: GateResult[]; envelope: Envelope | null };

const pass = (name: string, detail: string): GateResult => ({ name, passed: true, detail });
const fail = (name: string, detail: string): GateResult => ({ name, passed: false, detail });
const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * Check the agent's claims against git and the files (SSSF-derived gates). "Code disposes":
 * nothing counts as done because the agent said so.
 */
export async function verify(v: VerifyInput): Promise<Verification> {
  const results: GateResult[] = [];
  const parsed = parseEnvelope(v.finalText);
  const envelope = parsed.ok ? parsed.envelope : null;

  if (!parsed.ok) results.push(fail("envelope_present", parsed.error));
  else if (parsed.envelope.issue !== v.issuePath) {
    results.push(fail("envelope_present", `the block names ${parsed.envelope.issue}, the run was for ${v.issuePath}`));
  } else results.push(pass("envelope_present", `outcome ${parsed.envelope.outcome}`));

  if (envelope?.outcome === "done") {
    results.push(await commitExists(v, envelope));
    results.push(statusIs(v, [v.contract.status.done], "done"));
    results.push(await treeClean(v));
    results.push(await envelopeMatchesDiff(v, envelope));
    results.push(await gatePasses(v));
  } else if (envelope?.outcome === "escalated") {
    results.push(statusIs(v, v.contract.status.escalated, "escalated"));
    results.push(await questionWritten(v));
    results.push(await treeClean(v));
  } else {
    // No usable claim to check; report the state of the tree so the correction has something to go on.
    results.push(await treeClean(v));
  }
  return { results, envelope };
}

async function newCommits(v: VerifyInput): Promise<string[]> {
  const r = await git(v.targetPath, ["rev-list", `${v.headAtStart}..HEAD`]);
  return r.ok ? r.out.split("\n").filter(Boolean) : [];
}

async function commitExists(v: VerifyInput, e: Envelope): Promise<GateResult> {
  const commits = await newCommits(v);
  if (commits.length === 0) return fail("commit_exists", "no new commit since the run started");
  if (e.commit && !commits.some((c) => c.startsWith(e.commit!) || e.commit!.startsWith(c))) {
    return fail("commit_exists", `the block names commit ${e.commit}, which is not among the ${count(commits.length, "new commit")}`);
  }
  return pass("commit_exists", count(commits.length, "new commit"));
}

function currentStatus(v: VerifyInput): string | null {
  try {
    const text = readFileSync(join(v.targetPath, v.issuePath), "utf8");
    const end = text.search(/^## /m);
    const header = end === -1 ? text : text.slice(0, end);
    return v.contract.status.pattern.exec(header)?.[1] ?? null;
  } catch {
    return null;
  }
}

function statusIs(v: VerifyInput, want: string[], label: string): GateResult {
  const s = currentStatus(v);
  return want.includes(s ?? "")
    ? pass("status_is", `${v.issuePath} is ${s}`)
    : fail("status_is", `${v.issuePath} should be ${label} (${want.join(" or ")}) but is ${s ?? "without a status line"}`);
}

async function treeClean(v: VerifyInput): Promise<GateResult> {
  const d = await dirtyFiles(v.targetPath);
  if (!d.ok) return fail("tree_clean", d.error);
  return d.files!.length === 0
    ? pass("tree_clean", "nothing uncommitted")
    : fail("tree_clean", `uncommitted: ${d.files!.slice(0, 20).join(", ")}${d.files!.length > 20 ? ", …" : ""}`);
}

async function envelopeMatchesDiff(v: VerifyInput, e: Envelope): Promise<GateResult> {
  const r = await git(v.targetPath, ["diff", "--name-only", `${v.headAtStart}..HEAD`]);
  if (!r.ok) return fail("envelope_matches_diff", r.error);
  const actual = new Set(r.out.split("\n").filter(Boolean));
  const claimed = new Set(e.filesChanged.map((f) => f.replace(/^\.\//, "")));
  const notChanged = [...claimed].filter((f) => !actual.has(f));
  const notClaimed = [...actual].filter((f) => !claimed.has(f));
  if (notChanged.length + notClaimed.length === 0) return pass("envelope_matches_diff", `${count(actual.size, "file")}, as claimed`);
  const parts = [];
  if (notChanged.length) parts.push(`claimed but not changed: ${notChanged.join(", ")}`);
  if (notClaimed.length) parts.push(`changed but not claimed: ${notClaimed.join(", ")}`);
  return fail("envelope_matches_diff", parts.join("; "));
}

async function questionWritten(v: VerifyInput): Promise<GateResult> {
  const before = await git(v.targetPath, ["show", `${v.headAtStart}:${v.issuePath}`]);
  let now = "";
  try {
    now = readFileSync(join(v.targetPath, v.issuePath), "utf8");
  } catch {
    return fail("question_written", `${v.issuePath} can't be read`);
  }
  const was = before.ok ? commentsOf(before.out, v.contract) : "";
  const is = commentsOf(now, v.contract);
  return is.length > was.length && is.startsWith(was)
    ? pass("question_written", "a new comment was added")
    : fail("question_written", `no new comment under ${v.contract.comments} in ${v.issuePath}`);
}

async function gatePasses(v: VerifyInput): Promise<GateResult> {
  const r = await runCommand(v.loop.gate, v.targetPath, v.loop.timeoutSeconds * 1000);
  const tail = r.output.trim().split("\n").slice(-40).join("\n");
  if (r.timedOut) return fail("gate_passes", `${v.loop.gate} timed out after ${v.loop.timeoutSeconds} s\n${tail}`);
  return r.code === 0
    ? pass("gate_passes", `${v.loop.gate} passed\n${tail}`)
    : fail("gate_passes", `${v.loop.gate} exited with ${r.code}\n${tail}`);
}
