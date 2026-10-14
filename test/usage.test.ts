import { test } from "node:test";
import assert from "node:assert/strict";
import { addUsage, fmtUsage, resultUsage, usageTotals } from "../src/core/usage.ts";

const usd = (amount: number) => ({ amount, unit: "usd" as const });
const req = (amount: number) => ({ amount, unit: "premium-requests" as const });

test("usage adds within a unit and never across units", () => {
  assert.deepEqual(addUsage(null, null), null);
  assert.deepEqual(addUsage(usd(1), null), usd(1));
  assert.deepEqual(addUsage(usd(1), usd(0.5)), usd(1.5));
  assert.deepEqual(usageTotals([usd(1), req(0.33), null, usd(2), req(1)]), [usd(3), req(1.33)]);
});

test("formatting names the unit", () => {
  assert.equal(fmtUsage(null), "—");
  assert.equal(fmtUsage(usd(1.234)), "$1.23");
  assert.equal(fmtUsage(req(1)), "1 premium request");
  assert.equal(fmtUsage(req(0.33)), "0.33 premium requests");
});

test("result events stored before units read as dollars", () => {
  assert.deepEqual(resultUsage({ costUsd: 0.4 }), usd(0.4));
  assert.equal(resultUsage({ costUsd: null }), null);
  assert.deepEqual(resultUsage({ usage: req(2) }), req(2));
});
