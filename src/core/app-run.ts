import type { RunSpec } from "./contract.ts";

/**
 * Pure parts of running a target's own app: reading what the operating system says about its
 * processes and ports, and shaping what the dashboard shows. The driver does the spawning.
 */

/**
 * stopped   never started, or ended on purpose (or exited with code 0)
 * starting  spawned, no port open yet
 * running   a port is open
 * stopping  asked to end, not gone yet
 * crashed   ended by itself with an error while it was running
 * failed    never opened a port: it exited, or took too long
 */
export type AppState = "stopped" | "starting" | "running" | "stopping" | "crashed" | "failed";

export const APP_LIVE_STATES: AppState[] = ["starting", "running", "stopping"];

/** What the lamp beside the app says. */
export function appTone(state: AppState): "ready" | "running" | "stop" | "idle" {
  if (state === "running") return "ready";
  if (state === "starting" || state === "stopping") return "running";
  if (state === "crashed" || state === "failed") return "stop";
  return "idle";
}

/** What the page says beside the lamp. */
export function appStateLabel(state: AppState): string {
  switch (state) {
    case "stopped": return "Not running";
    case "starting": return "Starting";
    case "running": return "Running";
    case "stopping": return "Stopping";
    case "crashed": return "Crashed";
    case "failed": return "Didn't start";
  }
}

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*\u0007/g;

/** Dev servers colour their output when asked to; the log pane shows plain text. */
export function stripAnsi(s: string): string {
  return s.replace(ANSI, "");
}

export type ProcRow = { pid: number; ppid: number; pgid: number };

/** `ps -A -o pid=,ppid=,pgid=` */
export function parseProcessTable(text: string): ProcRow[] {
  const rows: ProcRow[] = [];
  for (const line of text.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s*$/.exec(line);
    if (m) rows.push({ pid: Number(m[1]), ppid: Number(m[2]), pgid: Number(m[3]) });
  }
  return rows;
}

/** The root, everything below it, and everything in its process group: what "the app" is made of. */
export function appPids(rows: ProcRow[], root: number): number[] {
  const out = new Set<number>();
  for (const r of rows) if (r.pid === root || r.pgid === root) out.add(r.pid);
  for (let grew = true; grew; ) {
    grew = false;
    for (const r of rows) {
      if (!out.has(r.pid) && out.has(r.ppid)) {
        out.add(r.pid);
        grew = true;
      }
    }
  }
  return [...out];
}

/** `lsof -Fpn` output → the TCP ports listening, lowest first. Names look like `*:3000`, `127.0.0.1:5173`, `[::1]:3000`. */
export function parseLsofPorts(out: string): number[] {
  const ports = new Set<number>();
  for (const line of out.split("\n")) {
    if (!line.startsWith("n")) continue;
    const m = /:(\d+)$/.exec(line.trim());
    if (m) ports.add(Number(m[1]));
  }
  return [...ports].sort((a, b) => a - b);
}

const URL_IN_LINE = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d{2,5})/i;

/** The port a dev server announces ("Local: http://localhost:5173/"), or null. */
export function portInLine(line: string): number | null {
  const m = URL_IN_LINE.exec(line);
  const port = m ? Number(m[1]) : NaN;
  return port >= 1 && port <= 65535 ? port : null;
}

/** The port the contract pins, from `port` or the port in `url`. */
export function pinnedPort(spec: RunSpec): number | null {
  if (spec.port !== undefined) return spec.port;
  if (!spec.url) return null;
  const u = new URL(spec.url);
  return u.port ? Number(u.port) : u.protocol === "https:" ? 443 : 80;
}

/** Where the browser goes: the contract's own link, else localhost at the port found. */
export function appLink(spec: RunSpec, port: number | null): string | null {
  if (spec.url) return spec.url;
  return port === null ? null : `http://localhost:${port}`;
}

/**
 * The app's environment: the factory's, without what only means something to the factory or to the
 * npm run that started it (a leaked NODE_ENV or PORT changes what a dev server does), then the contract's.
 */
export function appEnv(base: Record<string, string | undefined>, spec: RunSpec): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) {
    if (v === undefined) continue;
    if (k.startsWith("FACTORY_") || k.startsWith("npm_") || k === "INIT_CWD" || k === "NODE_ENV" || k === "PORT") continue;
    out[k] = v;
  }
  Object.assign(out, spec.env);
  if (spec.port !== undefined) out.PORT = String(spec.port);
  return out;
}
