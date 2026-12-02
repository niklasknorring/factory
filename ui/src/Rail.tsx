import { useEffect, useState } from "react";
import { AgentLimits } from "./AgentLimits.tsx";
import { agentLabel, appStateLabel, appTone, load, post, type Load, type TargetView, type Tone } from "./api.ts";
import { Lamp, StackLight } from "./Lamp.tsx";
import type { LiveState } from "./live.ts";
import { linkTo, type Place } from "./nav.ts";
import type { RailGroup } from "../../src/server/rail-groups.ts";

export function Rail({
  targets,
  live,
  selected,
  view,
  go,
  groupsVersion,
}: {
  targets: Load<TargetView[]>;
  live: LiveState;
  selected: string | null;
  view: Place["view"];
  go: (p: Place) => void;
  groupsVersion: number;
}) {
  const [groups, setGroups] = useState<Load<RailGroup[]>>({ state: "loading" });
  const [draft, setDraft] = useState<RailGroup[] | null>(null);
  const [original, setOriginal] = useState<RailGroup[]>([]);
  const [error, setError] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let stale = false;
    load<RailGroup[]>("/api/rail-groups").then((result) => {
      if (!stale) setGroups(result);
    });
    return () => { stale = true; };
  }, [groupsVersion]);

  function editGroups() {
    if (groups.state !== "ready") return;
    setOriginal(groups.data);
    setDraft(groups.data.map((group) => ({ ...group, targets: [...group.targets] })));
    setError([]);
  }

  async function saveGroups() {
    if (!draft || saving) return;
    setSaving(true);
    setError([]);
    const result = await post<RailGroup[]>("/api/rail-groups", { groups: draft, original });
    setSaving(false);
    if (result.state === "error") {
      setError(result.errors);
      setGroups(await load<RailGroup[]>("/api/rail-groups"));
    } else if (result.state === "ready") {
      setGroups(result);
      setDraft(null);
    }
  }

  function moveTarget(name: string, groupIndex: string) {
    setDraft((current) => current?.map((group, i) => ({
      ...group,
      targets: [...group.targets.filter((target) => target !== name), ...(String(i) === groupIndex ? [name] : [])],
    })) ?? null);
  }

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

      <div className="rail-heading-row">
        <h2 className="rail-heading">Targets</h2>
        {groups.state === "ready" && !draft && (
          <button type="button" className="rail-text-button" onClick={editGroups}>Organize</button>
        )}
      </div>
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
        <p className="hint">No targets yet. Start a new project or onboard an existing repository.</p>
      )}
      {groups.state === "error" && <p className="hint" role="alert">{groups.errors.join(" ")}</p>}
      {draft && targets.state === "ready" && (
        <section className="group-editor" aria-label="Organize targets">
          <p className="hint">Create groups and choose where each target belongs. This does not change issue filing.</p>
          {draft.map((group, i) => (
            <div className="group-editor-name" key={i}>
              <label className="visually-hidden" htmlFor={`group-name-${i}`}>Group {i + 1} name</label>
              <input id={`group-name-${i}`} value={group.name} placeholder="Group name" onChange={(e) => {
                const name = e.target.value;
                setDraft((current) => current?.map((g, n) => n === i ? { ...g, name } : g) ?? null);
              }} />
              <button type="button" className="rail-text-button" aria-label={`Remove group ${group.name || i + 1}`} onClick={() => setDraft((current) => current?.filter((_, n) => n !== i) ?? null)}>Remove</button>
            </div>
          ))}
          <button type="button" className="rail-text-button group-add" onClick={() => setDraft((current) => [...(current ?? []), { name: "", targets: [] }])}>+ Add group</button>
          {draft.length > 0 && targets.data.map((target) => (
            <label className="group-assignment" key={target.name}>
              <span>{target.name}</span>
              <select value={String(draft.findIndex((group) => group.targets.includes(target.name)))} onChange={(e) => moveTarget(target.name, e.target.value)}>
                <option value="-1">Ungrouped</option>
                {draft.map((group, i) => <option value={i} key={i}>{group.name || `Group ${i + 1}`}</option>)}
              </select>
            </label>
          ))}
          {error.length > 0 && <p className="group-error" role="alert">{error.join(" ")}</p>}
          <div className="group-actions">
            <button type="button" onClick={saveGroups} disabled={saving}>{saving ? "Saving…" : "Save groups"}</button>
            <button type="button" className="rail-text-button" disabled={saving} onClick={() => { setDraft(null); setError([]); }}>Cancel</button>
          </div>
        </section>
      )}
      {targets.state === "ready" && (
        <div className="target-groups">
          {groups.state === "ready" && groups.data.map((group) => {
            const members = targets.data.filter((t) => group.targets.includes(t.name));
            const active = members.filter((t) => t.activeRun).length;
            return (
              <details className="target-group" key={group.name} open>
                <summary><span className="group-title">{group.name}</span><span className="group-count">{members.length}{active > 0 ? ` · ${active} running` : ""}</span></summary>
                <TargetList targets={members} selected={selected} view={view} go={go} />
              </details>
            );
          })}
          {(() => {
            const grouped = new Set(groups.state === "ready" ? groups.data.flatMap((group) => group.targets) : []);
            const ungrouped = targets.data.filter((t) => !grouped.has(t.name));
            return (
              <>
                {groups.state === "ready" && groups.data.length > 0 && ungrouped.length > 0 && <div className="ungrouped-heading">Ungrouped <span>{ungrouped.length}</span></div>}
                <TargetList targets={ungrouped} selected={selected} view={view} go={go} />
              </>
            );
          })()}
        </div>
      )}

      <AgentLimits />
    </aside>
  );
}

function TargetList({ targets, selected, view, go }: { targets: TargetView[]; selected: string | null; view: Place["view"]; go: (p: Place) => void }) {
  return (
    <ul className="targets">
      {targets.map((t) => {
        const { tone, label } = targetState(t);
        return (
          <li key={t.name}>
            <button type="button" className="target" aria-current={t.name === selected && view !== "bootstrap" ? "true" : undefined} onClick={() => go({ target: t.name, view: "board", issue: null })}>
              <Lamp tone={tone} />
              <span className="target-name">{t.name}</span>
              <span className="target-state">{label}</span>
              <span className="target-path" title={t.path}>{t.path}</span>
            </button>
            {t.activeRun && (
              <a className="target-run" {...linkTo({ target: t.name, view: "board", issue: null, run: t.activeRun.id }, go)}>
                <Lamp tone="running" /> Running {t.activeRun.issue.split("/").pop()}
              </a>
            )}
            {t.app && t.app.state !== "stopped" && (
              <a className="target-run" {...linkTo({ target: t.name, view: "run", issue: null }, go)}>
                <Lamp tone={appTone(t.app.state)} /> App: {appStateLabel(t.app.state).toLowerCase()}
              </a>
            )}
          </li>
        );
      })}
    </ul>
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
