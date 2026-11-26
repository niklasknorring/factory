import { parseContract } from "./contract.ts";

export { suggestPatterns, splitCommand, type PartSuggestion } from "./tool-pattern.ts";

// Loose on purpose: each agent checks its own syntax when the edited contract is parsed.
const PATTERN = /^[A-Za-z][A-Za-z0-9_.-]*(\(.+\))?$/;

export type AllowEdit = { ok: true; text: string; changed: boolean } | { ok: false; error: string };

/**
 * Add `pattern` to the active agent's allowed tools in a contract's JSON text. Refuses what the
 * contract denies on purpose, and anything that would leave the contract invalid.
 */
export function addAllowedTool(text: string, loop: string, pattern: string): AllowEdit {
  if (!PATTERN.test(pattern)) return { ok: false, error: `"${pattern}" is not a tool pattern like Bash(npm run *), shell(npm run) or write` };
  let raw: any;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { ok: false, error: `factory.config.json is not valid JSON: ${(e as Error).message}` };
  }
  const l = raw?.loops?.[loop];
  if (!l || typeof l !== "object") return { ok: false, error: `the contract has no loop named "${loop}"` };
  const current = parseContract(text);
  if (!current.ok) return { ok: false, error: `the contract is invalid: ${current.errors.join("; ")}` };
  const agent = current.contract.loops[loop]!.agent;
  const options = l.agentProfiles === undefined ? l : (l.agentProfiles[agent] ??= {});
  if (Array.isArray(options.disallowedTools) && options.disallowedTools.includes(pattern)) {
    return { ok: false, error: `${pattern} is in disallowedTools on purpose; change that by hand if you mean it` };
  }
  const allowed: string[] = Array.isArray(options.allowedTools) ? options.allowedTools : [];
  if (allowed.includes(pattern)) return { ok: true, text, changed: false };
  options.allowedTools = [...allowed, pattern];
  const out = `${JSON.stringify(raw, null, 2)}\n`;
  const check = parseContract(out);
  if (!check.ok) return { ok: false, error: `the contract would be invalid: ${check.errors.join("; ")}` };
  return { ok: true, text: out, changed: true };
}
