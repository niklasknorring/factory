import { useEffect, useState } from "react";

type TargetView = { name: string; path: string; reachable: boolean };
type Load<T> = { state: "loading" } | { state: "ready"; data: T } | { state: "error"; message: string };

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return (await res.json()) as T;
}

export function App() {
  const [targets, setTargets] = useState<Load<TargetView[]>>({ state: "loading" });

  useEffect(() => {
    getJson<TargetView[]>("/api/targets")
      .then((data) => setTargets({ state: "ready", data }))
      .catch((e: Error) => setTargets({ state: "error", message: e.message }));
  }, []);

  const serverUp = targets.state === "ready";

  return (
    <div className="shell">
      <aside className="rail" aria-label="Targets and run control">
        <h1 className="wordmark">Factory</h1>

        <p className="server">
          <Lamp tone={targets.state === "error" ? "stop" : serverUp ? "ready" : "idle"} />
          {targets.state === "error"
            ? "Server not reachable"
            : serverUp
              ? "Server running on this machine"
              : "Connecting…"}
        </p>

        <h2 className="rail-heading">Targets</h2>
        {targets.state === "error" && (
          <p className="hint">
            Start the server with <kbd>npm run dev</kbd>, then reload. ({targets.message})
          </p>
        )}
        {targets.state === "ready" && targets.data.length === 0 && (
          <p className="hint">Add a target repo to factory.json and restart the server.</p>
        )}
        {targets.state === "ready" && (
          <ul className="targets">
            {targets.data.map((t) => (
              <li key={t.name} className="target">
                <Lamp tone={t.reachable ? "ready" : "stop"} />
                <span className="target-name">{t.name}</span>
                <span className="target-path" title={t.path}>
                  {t.reachable ? t.path : `Folder not found: ${t.path}`}
                </span>
              </li>
            ))}
          </ul>
        )}
      </aside>

      <main className="board">
        <h2 className="board-heading">Backlog</h2>
        <p className="empty">
          Issues appear here once the backlog reader can read a target's issue files.
        </p>
      </main>
    </div>
  );
}

type Tone = "ready" | "running" | "stop" | "human" | "done" | "idle";

/** A signal lamp. Colour is never the only carrier: callers always put text beside it. */
function Lamp({ tone }: { tone: Tone }) {
  return <span className={`lamp lamp-${tone}`} aria-hidden="true" />;
}
