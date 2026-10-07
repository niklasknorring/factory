import { test } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { createApp } from "../src/server/app.ts";

const app = createApp({
  host: "127.0.0.1",
  port: 4700,
  dataDir: "/unused",
  targets: [
    { name: "here", path: tmpdir() },
    { name: "gone", path: "/no/such/dir/factory-test" },
  ],
});

test("health answers", async () => {
  const res = await app.request("/api/health");
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
});

test("targets report whether their path exists", async () => {
  const res = await app.request("/api/targets");
  const body = (await res.json()) as { name: string; reachable: boolean }[];
  assert.deepEqual(
    body.map((t) => [t.name, t.reachable]),
    [["here", true], ["gone", false]],
  );
});
