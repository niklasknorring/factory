import { AgentLimits } from "./AgentLimits.tsx";
import { agentLabel, type Load, type TargetView, type Tone } from "./api.ts";
import { Lamp, StackLight } from "./Lamp.tsx";
import type { LiveState } from "./live.ts";
import { linkTo, type Place } from "./nav.ts";

export function Rail({
  targets,
  live,
  selected,
  view,
  go,
}: {
  targets: Load<TargetView[]>;
  live: LiveState;
  selected: string | null;
  view: Place["view"];
  go: (p: Place) => void;
}) {
  const running = targets.state === "ready" ? targets.data.filter((t) => t.activeRun).length : 0;
  const lit =
    live === "paused" ? "running"
    : targets.state === "error" ? "stop"
    : targets.state === "ready" && live === "live" ? (running > 0 ? "running" : "ready")
    : "idle";

  return (
    <aside className="rail" aria-label="Targets">
      <div className="brand">
        <StackLight lit={lit} />
        <h1 className="wordmark">Factory</h1>
      </div>

      <p className="server" role="status">
        {live === "paused" ? (
          <>
            <Lamp tone="running" />
            Live updates paused. Reconnecting…
          </>
        ) : targets.state === "error" ? (
          <>
            <Lamp tone="stop" />
            Server not reachable
          </>
        ) : targets.state === "ready" && live === "live" ? (
          <>
            <Lamp tone={running > 0 ? "running" : "ready"} />
            {running > 0 ? `Live, ${running} ${running === 1 ? "run" : "runs"} active` : "Live, on this machine"}
          </>
        ) : (
          <>
            <Lamp tone="idle" />
            Connecting…
          </>
        )}
      </p>

      <h2 className="rail-heading">Targets</h2>
      <button
        type="button"
        className="new-project-button"
        aria-current={view === "bootstrap" ? "true" : undefined}
        onClick={() => go({ target: null, view: "bootstrap", issue: null })}
      >
        New project
      </button>
      {targets.state === "error" && <p className="hint">{targets.errors[0]}</p>}
      {targets.state === "ready" && targets.data.length === 0 && (
        <p className="hint">No targets yet. Start a new project, or add a repo to factory.json and restart the server.</p>
      )}
      {targets.state === "ready" && (
        <ul className="targets">
          {targets.data.map((t) => {
            const { tone, label } = targetState(t);
            return (
              <li key={t.name}>
                <button
                  type="button"
                  className="target"
                  aria-current={t.name === selected && view !== "bootstrap" ? "true" : undefined}
                  onClick={() => go({ target: t.name, view: "board", issue: null })}
                >
                  <Lamp tone={tone} />
                  <span className="target-name">{t.name}</span>
                  <span className="target-state">{label}</span>
                  <span className="target-path" title={t.path}>
                    {t.path}
                  </span>
                </button>
                {t.activeRun && (
                  <a className="target-run" {...linkTo({ target: t.name, view: "board", issue: null, run: t.activeRun.id }, go)}>
                    <Lamp tone="running" />
                    Running {t.activeRun.issue.split("/").pop()}
                  </a>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <AgentLimits />
    </aside>
  );
}

export function targetState(t: TargetView): { tone: Tone; label: string } {
  if (!t.reachable) return { tone: "stop", label: "Folder not found" };
  switch (t.contract?.state) {
    case "valid":
      return { tone: "ready", label: t.agent ? `Ready, runs on ${agentLabel(t.agent)}` : "Ready" };
    case "invalid":
      return { tone: "stop", label: "Contract invalid" };
    default:
      return { tone: "stop", label: "No factory.config.json" };
  }
}
