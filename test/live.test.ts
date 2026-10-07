import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { CONTRACT_FILE } from "../src/core/contract.ts";
import { createApp } from "../src/server/app.ts";
import { EventBus, type FactoryEvent } from "../src/server/events.ts";
import { fixedPrefix, watchTarget } from "../src/server/watch.ts";

const FIXTURE_CONTRACT = join(import.meta.dirname, "fixtures/target", CONTRACT_FILE);

function makeTarget() {
  const path = mkdtempSync(join(tmpdir(), "factory-live-"));
  copyFileSync(FIXTURE_CONTRACT, join(path, CONTRACT_FILE));
  mkdirSync(join(path, ".scratch/a/issues"), { recursive: true });
  writeFileSync(join(path, ".scratch/a/issues/01-x.md"), "# X\n\nStatus: ready-for-agent\n");
  return path;
}

function record(bus: EventBus) {
  const events: FactoryEvent[] = [];
  bus.subscribe((e) => events.push(e));
  return events;
}

test("fixedPrefix: the glob's directory before the first wildcard", () => {
  assert.equal(fixedPrefix(".scratch/*/issues/*.md"), ".scratch");
  assert.equal(fixedPrefix("docs/issues/*.md"), "docs/issues");
  assert.equal(fixedPrefix("*.md"), "");
  assert.equal(fixedPrefix("issues/one.md"), "issues");
});

test("editing an issue's status line publishes backlog-changed", async () => {
  const path = makeTarget();
  const bus = new EventBus();
  const events = record(bus);
  const stop = watchTarget({ name: "t", path }, bus, 50);
  try {
    await sleep(100); // let the OS watcher settle
    writeFileSync(join(path, ".scratch/a/issues/01-x.md"), "# X\n\nStatus: done\n");
    const started = Date.now();
    while (!events.some((e) => e.type === "backlog-changed") && Date.now() - started < 2000) await sleep(20);
    assert.ok(
      events.some((e) => e.type === "backlog-changed" && e.target === "t"),
      `no backlog-changed within 2 s; got ${JSON.stringify(events)}`,
    );
  } finally {
    stop();
  }
});

test("twenty writes within 200 ms cause at most two backlog events", async () => {
  const path = makeTarget();
  const bus = new EventBus();
  const events = record(bus);
  const stop = watchTarget({ name: "t", path }, bus, 150);
  try {
    // macOS may deliver the setup writes late; let them land, then count only the burst.
    await sleep(400);
    events.length = 0;
    for (let i = 0; i < 20; i++) {
      writeFileSync(join(path, `.scratch/a/issues/${String(i + 10)}-burst.md`), `# B${i}\n\nStatus: needs-triage\n`);
      await sleep(10);
    }
    await sleep(600);
    const n = events.filter((e) => e.type === "backlog-changed").length;
    assert.ok(n >= 1 && n <= 2, `expected 1–2 events, got ${n}`);
  } finally {
    stop();
  }
});

test("changing the contract publishes targets-changed", async () => {
  const path = makeTarget();
  const bus = new EventBus();
  const events = record(bus);
  const stop = watchTarget({ name: "t", path }, bus, 50);
  try {
    await sleep(100);
    writeFileSync(join(path, CONTRACT_FILE), "{ broken");
    const started = Date.now();
    while (!events.some((e) => e.type === "targets-changed") && Date.now() - started < 2000) await sleep(20);
    assert.ok(events.some((e) => e.type === "targets-changed"));
  } finally {
    stop();
  }
});

test("the SSE stream says hello, then forwards published events", async () => {
  const bus = new EventBus();
  const app = createApp({ host: "127.0.0.1", port: 4700, dataDir: "/unused", targets: [] }, { bus });
  const res = await app.request("/api/events");
  assert.equal(res.headers.get("content-type"), "text/event-stream");
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let text = "";
  const readUntil = async (needle: string) => {
    while (!text.includes(needle)) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value);
    }
  };
  await readUntil("event: hello");
  bus.publish({ type: "backlog-changed", target: "t" });
  await readUntil("backlog-changed");
  assert.match(text, /event: factory\ndata: {"type":"backlog-changed","target":"t"}/);
  // Cancelling the body is what a closed browser tab does; it must end the handler and its timer.
  await reader.cancel();
});
