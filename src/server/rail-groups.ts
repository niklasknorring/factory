import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type RailGroup = { name: string; targets: string[] };

export function validateRailGroups(value: unknown): string[] {
  if (!Array.isArray(value)) return ["Groups must be an array."];
  const errors: string[] = [];
  const names = new Set<string>();
  const targets = new Set<string>();
  for (const [i, group] of value.entries()) {
    if (!group || typeof group !== "object" || Array.isArray(group)) {
      errors.push(`Group ${i + 1} must be an object.`);
      continue;
    }
    const { name, targets: members } = group as Record<string, unknown>;
    if (typeof name !== "string" || !name.trim() || name !== name.trim()) errors.push(`Group ${i + 1} needs a name without surrounding spaces.`);
    else if (names.has(name)) errors.push(`Group "${name}" is named twice.`);
    else names.add(name);
    if (!Array.isArray(members) || !members.every((member) => typeof member === "string" && member.length > 0)) {
      errors.push(`Group ${i + 1} must have a list of target names.`);
      continue;
    }
    for (const member of members) {
      if (targets.has(member)) errors.push(`Target "${member}" belongs to more than one group.`);
      targets.add(member);
    }
  }
  return errors;
}

export function readRailGroups(dataDir: string): RailGroup[] {
  let text: string;
  try {
    text = readFileSync(join(dataDir, "rail-groups.json"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const groups: unknown = JSON.parse(text);
  const errors = validateRailGroups(groups);
  if (errors.length) throw new Error(errors.join(" "));
  return groups as RailGroup[];
}

export function writeRailGroups(dataDir: string, groups: RailGroup[]): void {
  const file = join(dataDir, "rail-groups.json");
  const temporary = `${file}.${randomUUID()}.tmp`;
  let written = false;
  try {
    writeFileSync(temporary, `${JSON.stringify(groups, null, 2)}\n`, { flag: "wx" });
    written = true;
    renameSync(temporary, file);
    written = false;
  } finally {
    if (written) unlinkSync(temporary);
  }
}
