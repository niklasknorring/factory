import { claudeAdapter } from "./claude.ts";
import { copilotAdapter } from "./copilot.ts";
import type { UsageUnit } from "../core/usage.ts";
import type { AgentAdapter, AgentProfileOptions } from "./types.ts";

export const DEFAULT_AGENT = "claude";

const ADAPTERS = new Map<string, AgentAdapter>([claudeAdapter, copilotAdapter].map((a) => [a.name, a]));

export const agentNames = (): string[] => [...ADAPTERS.keys()];

/** The adapter for a loop's `agent`. Contracts are validated against `agentNames`, so this only fails on a bug. */
export function agentFor(name: string | undefined): AgentAdapter {
  const a = ADAPTERS.get(name ?? DEFAULT_AGENT);
  if (!a) throw new Error(`unknown agent "${name}"`);
  return a;
}

/** "Claude Code" for "claude"; an unknown name as it is. */
export const agentLabel = (name: string): string => ADAPTERS.get(name)?.label ?? name;

/** Model, effort, and tool-preset choices for the profile editor. */
export function agentProfileOptions(name: string): AgentProfileOptions {
  const a = ADAPTERS.get(name);
  if (!a) throw new Error(`unknown agent "${name}"`);
  return a.profileOptions;
}

/** The unit an agent reports usage in; dollars for an unknown name, as runs from before other agents. */
export const agentUsageUnit = (name: string): UsageUnit => ADAPTERS.get(name)?.usageUnit ?? "usd";
