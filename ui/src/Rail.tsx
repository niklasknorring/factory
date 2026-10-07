import type { Load, TargetView, Tone } from "./api.ts";
import { Lamp } from "./Lamp.tsx";
import type { LiveState } from "./live.ts";

export function Rail({
  targets,
  live,
  selected,
  onSelect,
}: {
  targets: Load<TargetView[]>;
  live: LiveState;
  selected: string | null;
  onSelect: (name: string) => void;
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
                  onClick={() => onSelect(t.name)}
                >
                  <Lamp tone={tone} />
                  <span className="target-name">{t.name}</span>
                  <span className="target-state">{label}</span>
                  <span className="target-path" title={t.path}>
                    {t.path}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </aside>
  );
}

export function targetState(t: TargetView): { tone: Tone; label: string } {
  if (!t.reachable) return { tone: "stop", label: "Folder not found" };
  switch (t.contract?.state) {
    case "valid":
      return { tone: "ready", label: "Ready" };
    case "invalid":
      return { tone: "stop", label: "Contract invalid" };
    default:
      return { tone: "stop", label: "No factory.config.json" };
  }
}
