import { existsSync, watch, type FSWatcher } from "node:fs";
import { join } from "node:path";
import { CONTRACT_FILE, loadContract } from "../core/contract.ts";
import type { Target } from "./config.ts";
import { coalesce, type EventBus } from "./events.ts";

/**
 * Watch one target: its contract file, and the backlog glob's fixed leading directory (e.g. `.scratch`)
 * recursively. A contract change re-reads the glob and moves the backlog watch with it.
 */
export function watchTarget(target: Target, bus: EventBus, settleMs = 150): () => void {
  let backlogWatcher: FSWatcher | undefined;

  const backlogChanged = coalesce(() => bus.publish({ type: "backlog-changed", target: target.name }), settleMs);
  const contractChanged = coalesce(() => {
    watchBacklog();
    bus.publish({ type: "targets-changed" });
    bus.publish({ type: "backlog-changed", target: target.name });
  }, settleMs);

  const watchBacklog = () => {
    backlogWatcher?.close();
    backlogWatcher = undefined;
    const s = loadContract(target.path);
    if (s.state !== "valid") return;
    const dir = join(target.path, fixedPrefix(s.contract.backlog));
    if (!existsSync(dir)) return;
    backlogWatcher = watch(dir, { recursive: true }, (_event, file) => {
      if (!file || file.endsWith(".md")) backlogChanged();
    });
    backlogWatcher.on("error", () => backlogWatcher?.close());
  };

  let rootWatcher: FSWatcher | undefined;
  if (existsSync(target.path)) {
    rootWatcher = watch(target.path, (_event, file) => {
      if (file === CONTRACT_FILE) contractChanged();
    });
    rootWatcher.on("error", () => rootWatcher?.close());
  }
  watchBacklog();

  return () => {
    backlogChanged.cancel();
    contractChanged.cancel();
    backlogWatcher?.close();
    rootWatcher?.close();
  };
}

/** `.scratch/*\/issues/*.md` → `.scratch`; the part of a glob before its first wildcard segment. */
export function fixedPrefix(glob: string): string {
  const segs = glob.split("/");
  const i = segs.findIndex((s) => s.includes("*"));
  return segs.slice(0, i === -1 ? segs.length - 1 : i).join("/");
}
