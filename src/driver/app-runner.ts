import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { createConnection } from "node:net";
import { resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import { appEnv, appLink, appPids, parseLsofPorts, parseProcessTable, pinnedPort, portInLine, stripAnsi, type AppState } from "../core/app-run.ts";
import type { RunSpec } from "../core/contract.ts";
import type { Target } from "../server/config.ts";
import type { EventBus } from "../server/events.ts";

/** What the Run tab shows for one target. */
export type AppView = {
  target: string;
  state: AppState;
  /** The command last started; null before the first start. */
  command: string | null;
  pid: number | null;
  /** Where the browser goes, once the app has a port. */
  url: string | null;
  port: number | null;
  /** Every port the app has open, lowest first. */
  ports: number[];
  startedAt: string | null;
  readyAt: string | null;
  endedAt: string | null;
  exitCode: number | null;
  signal: string | null;
  /** Why it is failed or crashed, in words. */
  message: string | null;
  /** Number of the newest log line; 0 when there is none. */
  logEnd: number;
};

export type AppLogLine = { n: number; text: string };
export type AppLogs = { lines: AppLogLine[]; /** Ask for lines after this number next time. */ next: number };

export type AppStart = { ok: true; view: AppView } | { ok: false; reason: string };

/** What the app's own process tree has open, and whether a port answers. Replaceable in tests. */
export type AppProbe = {
  /** TCP ports in listen state held by the process `root`, its children and its process group. */
  listening(root: number): Promise<number[]>;
  /** A connection to localhost:`port` is accepted. */
  accepts(port: number): Promise<boolean>;
};

export type AppRunnerDeps = {
  bus?: EventBus;
  probe?: AppProbe;
  /** How often to look for a port while starting. Once running, a fifth of that. Default 1000. */
  pollMs?: number;
  /** After SIGTERM, how long before SIGKILL. Default 5000. */
  graceMs?: number;
  now?: () => number;
};

const MAX_LINES = 2000;
const MAX_LINE = 4000;

type Slot = {
  target: Target;
  spec: RunSpec | null;
  state: AppState;
  child: ChildProcess | null;
  pid: number | null;
  port: number | null;
  ports: number[];
  announced: number | null;
  startedAt: number | null;
  readyAt: number | null;
  endedAt: number | null;
  exitCode: number | null;
  signal: string | null;
  message: string | null;
  /** Set while stopping an app that has to count as failed, not stopped (it never opened a port). */
  failWith: string | null;
  /** Settles when the child's pipes have closed, which is when nothing of the app is left. */
  exited: Promise<void> | null;
  timer: NodeJS.Timeout | undefined;
  logs: AppLogLine[];
  seq: number;
  logTimer: NodeJS.Timeout | undefined;
};

/**
 * Runs each target's own app (its dev server) from the dashboard: start, stop, restart, and what
 * state it is in. The app runs in its own process group, so stopping it ends its children too.
 * One app per target. Not kept across a server restart: the apps end with the factory.
 */
export class AppRunner {
  #slots = new Map<string, Slot>();
  #probe: AppProbe;

  constructor(private deps: AppRunnerDeps = {}) {
    this.#probe = deps.probe ?? systemProbe;
  }

  view(target: string): AppView {
    const s = this.#slots.get(target);
    if (!s) return emptyView(target);
    return {
      target,
      state: s.state,
      command: s.spec?.command ?? null,
      pid: s.state === "stopped" || s.state === "crashed" || s.state === "failed" ? null : s.pid,
      url: s.spec && s.state === "running" ? appLink(s.spec, s.port) : null,
      port: s.state === "running" ? s.port : null,
      ports: s.state === "running" ? s.ports : [],
      startedAt: iso(s.startedAt),
      readyAt: iso(s.readyAt),
      endedAt: iso(s.endedAt),
      exitCode: s.exitCode,
      signal: s.signal,
      message: s.message,
      logEnd: s.seq,
    };
  }

  /** Lines after number `after`, newest last. */
  logs(target: string, after = 0): AppLogs {
    const s = this.#slots.get(target);
    if (!s) return { lines: [], next: after };
    return { lines: s.logs.filter((l) => l.n > after), next: s.seq };
  }

  isLive(target: string): boolean {
    const s = this.#slots.get(target);
    return !!s && (s.state === "starting" || s.state === "running" || s.state === "stopping");
  }

  start(target: Target, spec: RunSpec): AppStart {
    const old = this.#slots.get(target.name);
    if (old && (old.state === "starting" || old.state === "running")) return { ok: false, reason: `${target.name}'s app is already ${old.state}` };
    if (old?.state === "stopping") return { ok: false, reason: `${target.name}'s app is still stopping` };

    const s: Slot = old ?? {
      target, spec, state: "stopped", child: null, pid: null, port: null, ports: [], announced: null, startedAt: null, readyAt: null,
      endedAt: null, exitCode: null, signal: null, message: null, failWith: null, exited: null, timer: undefined, logs: [], seq: 0, logTimer: undefined,
    };
    this.#slots.set(target.name, s);
    Object.assign(s, {
      target, spec, port: null, ports: [], announced: null, startedAt: this.#now(), readyAt: null, endedAt: null,
      exitCode: null, signal: null, message: null, failWith: null,
    });

    const cwd = resolve(target.path, spec.cwd);
    // The contract keeps cwd inside the target; a symlink must not lead out of it.
    const inside = cwd === resolve(target.path) || cwd.startsWith(resolve(target.path) + sep);
    if (!inside || !isDir(cwd)) {
      return this.#failBeforeStart(s, `the folder "${spec.cwd}" does not exist in ${target.name}`);
    }

    this.#log(s, `$ ${spec.command}   (in ${spec.cwd})`);
    // detached: its own process group, so stop() can end the dev server's children too.
    const child = spawn("sh", ["-c", spec.command], { cwd, detached: true, stdio: ["ignore", "pipe", "pipe"], env: appEnv(process.env, spec) });
    s.child = child;
    s.pid = child.pid ?? null;
    s.state = "starting";
    for (const stream of [child.stdout, child.stderr]) {
      createInterface({ input: stream, crlfDelay: Infinity }).on("line", (line) => {
        const text = stripAnsi(line);
        const port = portInLine(text);
        if (port !== null && s.child === child) s.announced = port;
        this.#log(s, text);
      });
    }
    s.exited = new Promise<void>((resolveExit) => {
      let done = false;
      const end = (code: number | null, signal: string | null, error?: string) => {
        if (done) return;
        done = true;
        this.#ended(s, child, code, signal, error);
        resolveExit();
      };
      child.on("error", (e) => end(null, null, e.message));
      child.on("close", (code, signal) => end(code, signal));
    });
    this.#changed(s);
    this.#schedule(s, child);
    return { ok: true, view: this.view(target.name) };
  }

  /** SIGTERM to the app's process group, SIGKILL after the grace period. Resolves once nothing is left. Stopping a stopped app is fine. */
  async stop(target: string): Promise<AppView> {
    const s = this.#slots.get(target);
    if (!s || !s.child || !s.exited || (s.state !== "starting" && s.state !== "running" && s.state !== "stopping")) return this.view(target);
    if (s.state !== "stopping") {
      s.state = "stopping";
      clearTimeout(s.timer);
      this.#changed(s);
      this.#log(s, "— stopping —");
      signalGroup(s.pid, "SIGTERM");
      const kill = setTimeout(() => signalGroup(s.pid, "SIGKILL"), this.deps.graceMs ?? 5000);
      kill.unref();
      void s.exited.then(() => clearTimeout(kill));
    }
    await s.exited;
    return this.view(target);
  }

  /** Stop, then start again with the contract as it is now. */
  async restart(target: Target, spec: RunSpec): Promise<AppStart> {
    await this.stop(target.name);
    return this.start(target, spec);
  }

  /** The server is going down: end every app, politely, within `graceMs`. */
  async stopAll(): Promise<void> {
    await Promise.all([...this.#slots.keys()].map((t) => this.stop(t)));
  }

  /** Last resort when the process is exiting and nothing can be awaited. */
  killAllNow(): void {
    for (const s of this.#slots.values()) if (s.child && s.state !== "stopped") signalGroup(s.pid, "SIGKILL");
  }

  #failBeforeStart(s: Slot, message: string): AppStart {
    s.state = "failed";
    s.message = message;
    s.endedAt = this.#now();
    this.#log(s, message);
    this.#changed(s);
    return { ok: false, reason: message };
  }

  #ended(s: Slot, child: ChildProcess, code: number | null, signal: string | null, error?: string): void {
    if (s.child !== child) return;
    clearTimeout(s.timer);
    const was = s.state;
    s.child = null;
    s.endedAt = this.#now();
    s.exitCode = code;
    s.signal = signal;
    s.port = null;
    s.ports = [];
    if (was === "stopping" && s.failWith) {
      s.state = "failed";
      s.message = s.failWith;
    } else if (was === "stopping") {
      s.state = "stopped";
      s.message = null;
    } else if (error) {
      s.state = "failed";
      s.message = `could not start: ${error}`;
    } else if (was === "starting") {
      s.state = "failed";
      s.message = `exited ${exitText(code, signal)} before it opened a port`;
    } else if (code === 0) {
      s.state = "stopped";
      s.message = null;
    } else {
      s.state = "crashed";
      s.message = `exited ${exitText(code, signal)}`;
    }
    this.#log(s, s.message ? `— ${s.message} —` : "— stopped —");
    this.#changed(s);
  }

  #schedule(s: Slot, child: ChildProcess): void {
    const poll = this.deps.pollMs ?? 1000;
    clearTimeout(s.timer);
    s.timer = setTimeout(() => void this.#tick(s, child), s.state === "running" ? poll * 5 : poll);
    s.timer.unref();
  }

  async #tick(s: Slot, child: ChildProcess): Promise<void> {
    if (s.child !== child || (s.state !== "starting" && s.state !== "running") || !s.spec) return;
    const spec = s.spec;
    let ports: number[] = [];
    try {
      const pin = pinnedPort(spec);
      if (pin !== null) ports = (await this.#probe.accepts(pin)) ? [pin] : [];
      else {
        ports = child.pid ? await this.#probe.listening(child.pid) : [];
        // No lsof, or a server in a container: believe the port it printed, if it answers.
        if (!ports.length && s.announced !== null && (await this.#probe.accepts(s.announced))) ports = [s.announced];
      }
    } catch {
      // A failed look is not a verdict; try again next time.
    }
    // The app may have been stopped or replaced while we looked.
    if (s.child !== child || (s.state !== "starting" && s.state !== "running")) return;

    if (ports.length) {
      const primary = s.port !== null && ports.includes(s.port) ? s.port : s.announced !== null && ports.includes(s.announced) ? s.announced : ports[0]!;
      const changed = s.state !== "running" || primary !== s.port || ports.join() !== s.ports.join();
      s.port = primary;
      s.ports = ports;
      if (s.state === "starting") {
        s.state = "running";
        s.readyAt = this.#now();
        this.#log(s, `— running on ${appLink(spec, primary)} —`);
      }
      if (changed) this.#changed(s);
    } else if (s.state === "starting" && this.#now() - (s.startedAt ?? 0) > spec.readyTimeoutSeconds * 1000) {
      // Stopping ends it as "failed", with this reason, rather than as "stopped".
      s.failWith = `no port opened within ${spec.readyTimeoutSeconds} s`;
      void this.stop(s.target.name);
      return;
    }
    this.#schedule(s, child);
  }

  #log(s: Slot, text: string): void {
    s.logs.push({ n: ++s.seq, text: text.length > MAX_LINE ? `${text.slice(0, MAX_LINE)}…` : text });
    if (s.logs.length > MAX_LINES * 1.25) s.logs.splice(0, s.logs.length - MAX_LINES);
    // Lines come in bursts; tell browsers at most every 200 ms.
    if (!s.logTimer) {
      s.logTimer = setTimeout(() => {
        s.logTimer = undefined;
        this.deps.bus?.publish({ type: "app-log", target: s.target.name });
      }, 200);
      s.logTimer.unref();
    }
  }

  #changed(s: Slot): void {
    this.deps.bus?.publish({ type: "app-changed", target: s.target.name });
  }

  #now(): number {
    return (this.deps.now ?? Date.now)();
  }
}

function emptyView(target: string): AppView {
  return { target, state: "stopped", command: null, pid: null, url: null, port: null, ports: [], startedAt: null, readyAt: null, endedAt: null, exitCode: null, signal: null, message: null, logEnd: 0 };
}

const iso = (t: number | null) => (t === null ? null : new Date(t).toISOString());
const exitText = (code: number | null, signal: string | null) => (signal ? `on ${signal}` : `with code ${code}`);

function signalGroup(pid: number | null, sig: NodeJS.Signals): void {
  if (pid === null) return;
  try {
    process.kill(-pid, sig);
  } catch {
    // Already gone.
  }
}

function isDir(p: string): boolean {
  try {
    return existsSync(p) && statSync(p).isDirectory();
  } catch {
    return false;
  }
}

const run = (cmd: string, args: string[]): Promise<string> =>
  new Promise((done) => {
    // lsof exits 1 when it finds nothing; its output is still what we want.
    execFile(cmd, args, { timeout: 5000, maxBuffer: 4 * 1024 * 1024 }, (_err, stdout) => done(String(stdout ?? "")));
  });

/** Looks at the real machine: `ps` for who belongs to the app, `lsof` for what they listen on. */
export const systemProbe: AppProbe = {
  async listening(root) {
    const pids = appPids(parseProcessTable(await run("ps", ["-A", "-o", "pid=,ppid=,pgid="])), root);
    if (!pids.length) return [];
    return parseLsofPorts(await run("lsof", ["-nP", "-a", "-iTCP", "-sTCP:LISTEN", "-p", pids.join(","), "-Fn"]));
  },
  async accepts(port) {
    for (const host of ["127.0.0.1", "::1"]) {
      const ok = await new Promise<boolean>((done) => {
        const c = createConnection({ port, host });
        c.setTimeout(1000);
        c.once("connect", () => (c.destroy(), done(true)));
        c.once("timeout", () => (c.destroy(), done(false)));
        c.once("error", () => done(false));
      });
      if (ok) return true;
    }
    return false;
  },
};
