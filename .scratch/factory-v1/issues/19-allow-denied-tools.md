# Allow a denied tool call from the run page

Status: done (2026-10-07)

Independent. Asked for by the owner after the first real run (16): five calls
were denied and the only way to allow them was editing factory.config.json.

## What

Each tool call headless mode refused is listed on the run page with the
pattern that would let it through next time, editable, and an "Allow in
future runs" button that adds it to the loop's `allowedTools` in the target's
`factory.config.json` and commits only that file.

## Acceptance

- Suggestions for the five real denials of run 16: chains are split into the
  commands Claude Code checks one by one; read-only parts need nothing;
  shell file writes and nested commands get no pattern, with the reason;
  risky commands get a warning.
- Allowing commits only the contract, is idempotent, refuses junk patterns,
  patterns in `disallowedTools`, uncommitted contract edits and an active run.
- The UI shows what is already allowed.

## Comments

2026-10-07 — Built.

- `src/core/tool-pattern.ts` (`splitCommand`, `suggestPatterns`), import-free
  because the UI bundles it; `src/core/allow.ts` (`addAllowedTool`, validates
  the result with `parseContract`); `src/driver/allow.ts` (`allowTool`: dirty
  check, edit, commit only `factory.config.json`, restore on a failed commit).
- API: `GET /api/targets/:name/loops/:loop/tools`, `POST
  /api/targets/:name/allow`.
- First version suggested nothing for all five real denials (every one was a
  chain such as `npx eslint … && echo clean`); the suggester now splits chains
  quote-aware, as Claude Code checks each part.
- Bug caught in the owner's running dev UI: the UI imported `allow.ts`, which
  pulls in `node:fs` through `contract.ts`; Vite builds that but the page dies
  in the browser. Fixed by the import-free module, and guarded by
  `test/ui-imports.test.ts`, which walks the UI's runtime import graph for
  `node:` imports (verified to fail on the old import).
- Browser-checked: the real run 16 view (no clicks) shows `npx eslint` and
  `npm run` as allowed, `sed` and `xargs` with warnings, the heredoc with its
  reason; clicking Allow on the sandbox committed `chore(factory): allow
  Bash(touch *) in issue runs` and the row turned "Allowed in <sha>".
