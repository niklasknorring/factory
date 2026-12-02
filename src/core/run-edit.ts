import { parseContract } from "./contract.ts";

export type RunInput = { command: string; cwd?: string; port?: number; url?: string };
export type RunEdit = { ok: true; text: string; changed: boolean } | { ok: false; error: string };

/**
 * Set the contract's `run` block in its JSON text. Keeps whatever else the block already says
 * (env, ready timeout) and refuses anything that would leave the contract invalid.
 */
export function setRun(text: string, input: RunInput): RunEdit {
  let raw: any;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { ok: false, error: `factory.config.json is not valid JSON: ${(e as Error).message}` };
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { ok: false, error: "the contract's top level must be an object" };
  const current = parseContract(text);
  if (!current.ok) return { ok: false, error: `the contract is invalid: ${current.errors.join("; ")}` };

  const old = typeof raw.run === "object" && raw.run !== null ? raw.run : {};
  const run: Record<string, unknown> = { ...old, command: input.command.trim() };
  for (const key of ["cwd", "port", "url"] as const) {
    if (input[key] === undefined) delete run[key];
    else run[key] = input[key];
  }
  raw.run = run;
  const out = `${JSON.stringify(raw, null, 2)}\n`;
  const check = parseContract(out);
  if (!check.ok) return { ok: false, error: `that run setting is not valid: ${check.errors.join("; ")}` };
  return { ok: true, text: out, changed: out !== text };
}
