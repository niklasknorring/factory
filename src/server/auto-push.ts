import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The owner's choice, per target, to push automatically once a run or drain ends done. It lives in the
 * factory's data dir (not the target's contract): the contract's `push` says the factory *may* push, this
 * says whether it does so without being asked. Off until the owner turns it on.
 */
const FILE = "auto-push.json";

function read(dataDir: string): Record<string, boolean> {
  try {
    const v: unknown = JSON.parse(readFileSync(join(dataDir, FILE), "utf8"));
    return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, boolean>) : {};
  } catch {
    // Missing or unreadable: nothing is switched on, so nothing pushes.
    return {};
  }
}

export function autoPushOn(dataDir: string, target: string): boolean {
  return read(dataDir)[target] === true;
}

export function setAutoPush(dataDir: string, target: string, on: boolean): void {
  const file = join(dataDir, FILE);
  const tmp = `${file}.${randomUUID()}.tmp`;
  const next = { ...read(dataDir), [target]: on };
  try {
    writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { flag: "wx" });
    renameSync(tmp, file);
  } catch (e) {
    try {
      unlinkSync(tmp);
    } catch {
      // Never written.
    }
    throw e;
  }
}
