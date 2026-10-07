import { useEffect, useState } from "react";
import { post } from "./api.ts";

/**
 * Two clicks to stop: the first arms the button for a few seconds, the second stops the run.
 * Stopping kills the agent and stashes its uncommitted work, so it should never happen by accident.
 */
export function StopButton({ runId }: { runId: string }) {
  const [state, setState] = useState<"idle" | "armed" | "stopping" | { error: string }>("idle");

  useEffect(() => {
    if (state !== "armed") return;
    const t = setTimeout(() => setState("idle"), 4000);
    return () => clearTimeout(t);
  }, [state]);

  const click = async () => {
    if (state === "idle" || typeof state === "object") return setState("armed");
    if (state !== "armed") return;
    setState("stopping");
    const r = await post(`/api/runs/${runId}/stop`, {});
    if (r.state === "error") setState({ error: r.errors[0] ?? "Stopping failed." });
  };

  return (
    <span className="stop-button">
      <button type="button" onClick={click} disabled={state === "stopping"} data-armed={state === "armed" || undefined}>
        {state === "armed" ? "Click again to stop" : state === "stopping" ? "Stopping…" : "Stop run"}
      </button>
      {state === "armed" && <span className="hint">Uncommitted work is stashed; commits stay.</span>}
      {typeof state === "object" && <span className="run-error">{state.error}</span>}
    </span>
  );
}
