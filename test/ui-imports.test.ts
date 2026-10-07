import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

// The UI imports some shared modules from src/. If one of them (or anything it imports at runtime)
// reaches a Node built-in, Vite builds fine but the page dies in the browser. Walk the graph.
const UI = join(import.meta.dirname, "../ui/src");
const RUNTIME_IMPORT = /^\s*import\s+(?!type\b)[^;]*?from\s+["']([^"']+)["']|^\s*import\s+["']([^"']+)["']|^\s*export\s+(?!type\b)[^;]*?from\s+["']([^"']+)["']/gm;

function runtimeImports(file: string): string[] {
  const src = readFileSync(file, "utf8");
  return [...src.matchAll(RUNTIME_IMPORT)].map((m) => (m[1] ?? m[2] ?? m[3])!);
}

test("nothing the UI loads at runtime imports a Node built-in", () => {
  const seen = new Set<string>();
  const offenders: string[] = [];
  const queue = readdirSync(UI).filter((f) => /\.tsx?$/.test(f)).map((f) => join(UI, f));
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const spec of runtimeImports(file)) {
      if (spec.startsWith("node:")) offenders.push(`${file.replace(resolve(UI, "../.."), "")} imports ${spec}`);
      else if (spec.startsWith(".")) {
        const next = resolve(dirname(file), spec);
        if (existsSync(next) && /\.tsx?$/.test(next)) queue.push(next);
      }
    }
  }
  assert.deepEqual(offenders, []);
  assert.ok([...seen].some((f) => f.endsWith("tool-pattern.ts")), "the walk reaches shared modules");
});
