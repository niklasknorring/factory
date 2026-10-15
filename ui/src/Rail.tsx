import { AgentLimits } from "./AgentLimits.tsx";
import { agentLabel, type Load, type TargetView, type Tone } from "./api.ts";
import { Lamp } from "./Lamp.tsx";
import type { LiveState } from "./live.ts";
import { linkTo, type Place } from "./nav.ts";

export function Rail({
  targets,
  live,
  selected,
  go,
}: {
  targets: Load<TargetView[]>;
  live: LiveState;
  selected: string | null;
  go: (p: Place) => void;
}) {
  return (
    <aside className="rail" aria-label="Targets">
      <h1 className="wordmark">Factory</h1>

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
            <Lamp tone="ready" />
            Live, on this machine
          </>
        ) : (
          <>
            <Lamp tone="idle" />
            Connecting…
          </>
        )}
      </p>

      <h2 className="rail-heading">Targets</h2>
      {targets.state === "error" && <p className="hint">{targets.errors[0]}</p>}
      {targets.state === "ready" && targets.data.length === 0 && (
        <p className="hint">Add a target repo to factory.json and restart the server.</p>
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
                  aria-current={t.name === selected ? "true" : undefined}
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
