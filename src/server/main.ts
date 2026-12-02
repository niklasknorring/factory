import { mkdirSync, readFileSync, realpathSync, existsSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { EventBus } from "./events.ts";
import { watchTarget } from "./watch.ts";
import { agentNames } from "../agents/registry.ts";
import { localExecutor } from "../driver/executor.ts";
import { Runner } from "../driver/runner.ts";
import { Drainer } from "../driver/drain.ts";
import { AppRunner } from "../driver/app-runner.ts";
import { TraceStore } from "../driver/trace.ts";
import { LimitsBoard } from "../driver/limits.ts";
import { ChatService } from "../driver/chat.ts";
import { ChatStore } from "../driver/chat-store.ts";
import { refreshPortfolio } from "../driver/portfolio.ts";
import { BootstrapService } from "../driver/bootstrap.ts";
import { registerTarget } from "../onboard/register.ts";

const root = resolve(import.meta.dirname, "../..");
// FACTORY_CONFIG points at another config, e.g. to run a second instance on another port.
const configFile = process.env.FACTORY_CONFIG ? resolve(process.env.FACTORY_CONFIG) : resolve(root, "factory.json");
const result = loadConfig(configFile);
if (!result.ok) {
  console.error(`${configFile} is invalid:\n` + result.errors.map((e) => `  - ${e}`).join("\n"));
  process.exit(1);
}
const config = result.config;
mkdirSync(config.dataDir, { recursive: true });

const bus = new EventBus();
for (const t of config.targets) watchTarget(t, bus);

const trace = new TraceStore(config.dataDir);
const interrupted = trace.closeInterrupted();
if (interrupted) console.log(`closed ${interrupted} run(s) left open by a previous factory process`);
// FACTORY_<AGENT>, e.g. FACTORY_CLAUDE='["node","test/fixtures/fake-claude.mjs"]', swaps that agent for a fake.
const commands = { ...config.agents };
for (const name of agentNames()) {
  const env = process.env[`FACTORY_${name.toUpperCase()}`];
  if (env) commands[name] = JSON.parse(env) as string[];
}
const executor = localExecutor(commands);
const limits = new LimitsBoard({ trace });
limits.seed();
// A digest of every target's own agent instructions and CI/CD, rebuilt before each run and chat turn,
// so an agent designing in one project can look at how the others do the same thing.
const reference = () => refreshPortfolio(config.targets, resolve(config.dataDir, "portfolio"));
const runner = new Runner({ trace, executor, bus, limits, reference });
const drainer = new Drainer({ runner, bus });
const apps = new AppRunner({ bus });
const chatStore = new ChatStore(trace.db);
const chat = {
  store: chatStore,
  service: new ChatService({ store: chatStore, executor, bus, imagesDir: resolve(config.dataDir, "chat-images"), limits, reference }),
};

// A project made from the UI joins the running server: factory.json for the next start, the live list and a watcher now.
const bootstrap = new BootstrapService({
  executor,
  bus,
  limits,
  root,
  defaultParent: config.projectsDir ?? dirname(root),
  targetNames: () => config.targets.map((t) => t.name),
  targetPaths: () => config.targets.map((t) => t.path),
  register(name, path) {
    const current = loadConfig(configFile);
    if (!current.ok) return { ok: false, error: current.errors.join("; ") };
    if (current.config.targets.some((t) => t.name.toLowerCase() === name.toLowerCase())) return { ok: false, error: `A target named "${name}" is already registered. Restart the factory to refresh its targets.` };
    if (current.config.targets.some((t) => {
      try { return realpathSync(t.path) === realpathSync(path); } catch { return resolve(t.path) === resolve(path); }
    })) return { ok: false, error: "This repository is already registered. Restart the factory to refresh its targets." };
    const r = registerTarget(existsSync(configFile) ? readFileSync(configFile, "utf8") : null, path, name);
    if (!r.ok) return r;
    if (r.name !== name) return { ok: false, error: `The target name "${name}" or path is already registered as "${r.name}".` };
    if (r.changed) writeFileSync(configFile, r.text);
    const target = { name: r.name, path };
    if (!config.targets.some((t) => t.path === path)) {
      config.targets.push(target);
      watchTarget(target, bus);
    }
    bus.publish({ type: "targets-changed" });
    return { ok: true };
  },
});

const app = createApp(config, { bus, runner, drainer, apps, trace, chat, limits, bootstrap });
// Built UI, when present (npm start). In dev, Vite serves the UI and proxies /api here.
app.use("/*", serveStatic({ root: "ui/dist" }));

serve({ fetch: app.fetch, hostname: config.host, port: config.port }, (info) => {
  console.log(`factory listening on http://${config.host}:${info.port}`);
});

// The targets' apps live and die with the factory: no dev server is left running on a port nobody can stop.
process.on("exit", () => apps.killAllNow());
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void apps.stopAll().finally(() => process.exit(0));
  });
}
