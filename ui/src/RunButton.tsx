import { useState } from "react";
import type { Run } from "./api.ts";
import type { Place } from "./nav.ts";
import { PushWhenDone, usePushWhenDone } from "./PushWhenDone.tsx";

type Refusal = { errors: string[]; dirty?: string[] };

/** Starts a run of one issue and opens its live view; shows preflight's reasons when it refuses. */
export function RunButton({
  target,
  issue,
  go,
  compact = false,
  pushable = false,
}: {
  target: string;
  issue: string;
  go: (p: Place) => void;
  compact?: boolean;
  /** The target's contract opts in to pushing: offer push-when-done. */
  pushable?: boolean;
}) {
  const [pushWhenDone] = usePushWhenDone();
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);

  const start = async () => {
    setBusy(true);
    setRefusal(null);
    try {
      const res = await fetch(`/api/targets/${encodeURIComponent(target)}/runs`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ issue, ...(pushable ? { pushWhenDone } : {}) }),
      });
      const body = (await res.json().catch(() => ({}))) as { run?: Run } & Partial<Refusal>;
      if (res.ok && body.run) return go({ target, view: "board", issue: null, run: body.run.id });
      setRefusal({ errors: body.errors?.length ? body.errors : [`The server answered ${res.status}.`], dirty: body.dirty });
    } catch {
      setRefusal({ errors: ["The factory server is not reachable."] });
    } finally {
      setBusy(false);
    }
  };

  return (
    <span className={compact ? "run-button compact" : "run-button"}>
      <button type="button" onClick={start} disabled={busy}>
        {busy ? "Checking…" : compact ? "Run" : "Run this issue"}
      </button>
      {pushable && !compact && <PushWhenDone what="this issue" />}
      {refusal && (
        <span className="run-refusal" role="alert">
          <strong>Not started.</strong>
          {refusal.errors.map((e) => (
            <span key={e}>{e}</span>
          ))}
          {refusal.dirty && refusal.dirty.length > 0 && (
            <details>
              <summary>{refusal.dirty.length === 1 ? "1 uncommitted file" : `${refusal.dirty.length} uncommitted files`}</summary>
              <ul>
                {refusal.dirty.map((f) => (
                  <li key={f}>{f}</li>
                ))}
              </ul>
            </details>
          )}
        </span>
      )}
    </span>
  );
}
