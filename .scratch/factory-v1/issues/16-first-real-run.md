# First real run against riddarhuset2

Status: ready-for-human

Depends on 08, 09. Also needs riddarhuset2's `.scratch/factory-target/issues/01-factory-contract-and-envelope.md`.

## What

The owner picks a trivial ready-for-agent issue in riddarhuset2 and runs it
from the factory UI with a real model, end to end.

## Acceptance

- The run goes preflight → agent → stop-hook → verify → done (or escalates
  with a sensible reason), and the commit lands on riddarhuset2's `main`.
- Cost and duration recorded; anything surprising written under Comments as
  new issues.
