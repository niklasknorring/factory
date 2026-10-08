import { test } from "node:test";
import assert from "node:assert/strict";
import { waitingOrder } from "../ui/src/api.ts";

test("waitingOrder: the issue a run is working on is not next", () => {
  const plan = { pickOrder: ["a/01.md", "a/02.md", "b/01.md"] };
  assert.deepEqual(waitingOrder(plan, null), plan.pickOrder);
  assert.deepEqual(waitingOrder(plan, "a/01.md"), ["a/02.md", "b/01.md"]);
  assert.deepEqual(waitingOrder(plan, "c/09.md"), plan.pickOrder, "a run on an issue not in the order changes nothing");
});
