/**
 * What the driver does after verification. Pure: the runner feeds it facts, it names the next step.
 *
 *   agent → verify ─ pass ──────────────────────────→ record (done / escalated by the agent)
 *                  └ fail ─ first time → correct → verify ─ pass → record
 *                                                         └ fail → escalate (by the factory)
 */
export type AgentOutcome = "done" | "escalated" | null;

export type Step =
  | { do: "record"; status: "done" | "escalated" }
  | { do: "correct" }
  | { do: "escalate" };

export function nextStep(f: { verified: boolean; outcome: AgentOutcome; corrections: number }): Step {
  if (f.verified && f.outcome !== null) return { do: "record", status: f.outcome };
  if (f.corrections === 0) return { do: "correct" };
  return { do: "escalate" };
}

export type GateResult = { name: string; passed: boolean; detail: string };

/** The prompt that resumes the agent's own session after a failed verification. */
export function correctionPrompt(issuePath: string, failed: GateResult[]): string {
  return [
    `The factory checked your work on ${issuePath} and these checks failed:`,
    "",
    ...failed.map((g) => `- ${g.name}: ${g.detail}`),
    "",
    "Fix what they point at, then end your final message with a new ```factory-result block.",
    "If you can't, escalate the issue the way your loop describes, and report outcome \"escalated\".",
  ].join("\n");
}
