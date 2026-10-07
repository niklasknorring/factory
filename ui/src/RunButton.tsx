import { useState } from "react";
import { post, type Run } from "./api.ts";
import type { Place } from "./nav.ts";

/** Starts a run of one issue and opens its live view. */
export function RunButton({
  target,
  issue,
  go,
  compact = false,
}: {
  target: string;
  issue: string;
  go: (p: Place) => void;
  compact?: boolean;
}) {
  const [state, setState] = useState<{ busy: boolean; error?: string }>({ busy: false });
  const start = async () => {
    setState({ busy: true });
    const r = await post<{ run: Run }>(`/api/targets/${encodeURIComponent(target)}/runs`, { issue });
    if (r.state === "ready") go({ target, view: "board", issue: null, run: r.data.run.id });
    else setState({ busy: false, error: r.state === "error" ? r.errors[0] : undefined });
  };
  return (
    <span className={compact ? "run-button compact" : "run-button"}>
      <button type="button" onClick={start} disabled={state.busy}>
        {state.busy ? "Starting…" : compact ? "Run" : "Run this issue"}
      </button>
      {state.error && <span className="run-error" role="alert">{state.error}</span>}
    </span>
  );
}
