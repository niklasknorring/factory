import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { planBacklog, readBacklog } from "../core/backlog.ts";
import { loadContract } from "../core/contract.ts";
import { preflight } from "../driver/preflight.ts";

export type Check = { name: string; ok: boolean; detail: string };
export type Report = { ok: boolean; checks: Check[]; ready: number; total: number };

/**
 * Is the target ready for the factory to run? Same checks the factory makes before a run
 * (contract, backlog, clean tree, branch, a commit) plus the things that make a run succeed:
 * the loop's skill exists and speaks the result-block protocol, every ready issue has acceptance.
 * `registered` is whether factory.json lists the target; omit it when checking before registration.
 */
export async function verifyTarget(path: string, o: { registered?: boolean }): Promise<Report> {
  const checks: Check[] = [];
  const add = (name: string, ok: boolean, detail: string) => void checks.push({ name, ok, detail });

  const loaded = loadContract(path);
  if (loaded.state !== "valid") {
    add("contract", false, loaded.state === "missing" ? "factory.config.json is missing" : loaded.errors.join("; "));
    return finish(checks, 0, 0);
  }
  const contract = loaded.contract;
  add("contract", true, "factory.config.json is valid");

  const backlog = readBacklog(path, contract);
  if (!backlog.ok) {
    add("backlog", false, backlog.errors.join("; "));
    return finish(checks, 0, 0);
  }
  const plan = planBacklog(backlog.issues, contract);
  add("backlog", true, `${backlog.issues.length} issues in ${new Set(backlog.issues.map((i) => i.feature)).size} feature(s)`);

  const ready = plan.issues.filter((i) => i.pick.state === "pickable");
  add("runnable issue", ready.length > 0, ready.length > 0 ? `${ready.length} ready; first: ${plan.pickOrder[0]}` : "nothing is ready-for-agent with its dependencies done");

  const noAccept = ready.filter((i) => !i.hasAcceptance).map((i) => i.path);
  add("acceptance", noAccept.length === 0, noAccept.length === 0 ? "every ready issue has an acceptance section" : `missing in: ${noAccept.join(", ")}`);

  const unknown = [...new Set(backlog.issues.filter((i) => i.status === null).map((i) => i.path))];
  add("status lines", unknown.length === 0, unknown.length === 0 ? "every issue has a status line" : `no status line: ${unknown.join(", ")}`);

  const loop = contract.loops.issue ?? Object.values(contract.loops)[0]!;
  const skill = /^\/([\w-]+)/.exec(loop.command)?.[1];
  const skillFile = skill ? [".claude/skills", ".agents/skills"].map((d) => join(path, d, skill, "SKILL.md")).find(existsSync) : undefined;
  if (!skill) add("loop skill", true, `command "${loop.command}" is not a slash command; nothing to check`);
  else if (!skillFile) add("loop skill", false, `/${skill} has no SKILL.md under .claude/skills or .agents/skills`);
  else {
    const text = readFileSync(skillFile, "utf8");
    add("loop skill", text.includes("factory-result"), text.includes("factory-result") ? `/${skill} reports with the factory-result block` : `/${skill} never mentions the factory-result block, so no run could pass verification`);
  }

  const first = plan.pickOrder[0] ?? backlog.issues[0]!.path;
  const pre = await preflight(path, first, contract.branch);
  add("git state", pre.ok, pre.ok ? `clean, on ${contract.branch}, has commits` : pre.reasons.join("; "));

  if (o.registered !== undefined) add("registered", o.registered, o.registered ? "listed in factory.json" : "not in factory.json");

  return finish(checks, ready.length, backlog.issues.length);
}

function finish(checks: Check[], ready: number, total: number): Report {
  return { ok: checks.every((c) => c.ok), checks, ready, total };
}
