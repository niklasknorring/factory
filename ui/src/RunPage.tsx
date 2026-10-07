import { useEffect, useRef, useState } from "react";
import {
  fmtCost,
  fmtDuration,
  load,
  type AgentEvent,
  type BacklogPlan,
  type RunEvents,
  type RunView,
  type StoredEvent,
} from "./api.ts";
import { Lamp } from "./Lamp.tsx";
import { Problem } from "./Problem.tsx";
import { StopButton } from "./StopButton.tsx";
import { linkTo, type Place } from "./nav.ts";

/** One run, live while it runs and as history after: same view, same cursor reads. */
export function RunPage({
  runId,
  plan,
  signal,
  back,
  go,
}: {
  runId: string;
  plan: BacklogPlan | null;
  /** Changes whenever the server says this run changed. */
  signal: number;
  back: Place;
  go: (p: Place) => void;
}) {
  const [view, setView] = useState<RunView | null>(null);
  const [events, setEvents] = useState<StoredEvent[]>([]);
  const [error, setError] = useState<string[] | null>(null);
  const cursor = useRef(0);
  const now = useNow(view?.run.status === "running");

  useEffect(() => {
    cursor.current = 0;
    setEvents([]);
    setView(null);
    setError(null);
  }, [runId]);

  useEffect(() => {
    let live = true;
    (async () => {
      const v = await load<RunView>(`/api/runs/${runId}`);
      if (!live) return;
      if (v.state === "error") return setError(v.errors);
      if (v.state === "ready") setView(v.data);
      // Drain everything after the cursor; a long run can have more than one page.
      for (;;) {
        const e = await load<RunEvents>(`/api/runs/${runId}/events?after=${cursor.current}`);
        if (!live || e.state !== "ready" || e.data.events.length === 0) break;
        cursor.current = e.data.events.at(-1)!.id;
        setEvents((old) => [...old, ...e.data.events]);
      }
    })();
    return () => {
      live = false;
    };
  }, [runId, signal]);

  const backLink = (
    <a className="back" {...linkTo(back, go)}>
      Back to {back.issue ? "the issue" : "the board"}
    </a>
  );
  if (error) return <>{backLink}<Problem title="This run can't be shown" errors={error} /></>;
  if (!view) return <>{backLink}<p className="empty">Opening the run…</p></>;

  const { run, phases } = view;
  const issue = plan?.issues.find((i) => i.path === run.issue);
  const ended = run.endedAt ? Date.parse(run.endedAt) : now;
  const tone = run.status === "running" ? "running" : run.status === "done" ? "ready" : "stop";
  const statusText = { running: "Running", done: "Finished", failed: "Failed", aborted: "Stopped" }[run.status];

  return (
    <article className="run" aria-labelledby="run-title">
      {backLink}
      <header className="issue-header">
        <p className="issue-feature">Run of {issue?.feature ?? run.issue}</p>
        <h3 id="run-title" className="issue-title">
          {issue ? (
            <a className="quiet-link" {...linkTo({ ...back, issue: run.issue, run: null }, go)}>
              {issue.title}
            </a>
          ) : (
            run.issue
          )}
        </h3>
        <dl className="issue-facts">
          <div>
            <dt>Status</dt>
            <dd>
              <span role="status" className="run-status">
                <Lamp tone={tone} /> {statusText}
              </span>
              {run.status === "running" && <StopButton runId={run.id} />}
            </dd>
          </div>
          {run.error && (
            <div>
              <dt>Why</dt>
              <dd className="warn">{run.error}</dd>
            </div>
          )}
          <div>
            <dt>Time</dt>
            <dd>{fmtDuration(ended - Date.parse(run.startedAt))}</dd>
          </div>
          <div>
            <dt>Cost</dt>
            <dd title="What the same tokens would cost on the API. On a Claude plan this counts toward usage limits instead.">
              {fmtCost(run.costUsd ?? lastCost(events))} API-equivalent{run.turns !== null ? `, ${run.turns} turns` : ""}
            </dd>
          </div>
          {run.headAtStart && (
            <div>
              <dt>Started at</dt>
              <dd className="issue-path">{run.headAtStart.slice(0, 10)}</dd>
            </div>
          )}
          {run.status !== "running" && run.headAtStart && (
            <div>
              <dt>Commits</dt>
              <dd className="commits">
                {run.commits.length === 0 ? (
                  "None"
                ) : (
                  <ul>
                    {run.commits.map((c) => (
                      <li key={c}>{c}</li>
                    ))}
                  </ul>
                )}
              </dd>
            </div>
          )}
          {run.stash && (
            <div>
              <dt>Stashed</dt>
              <dd className="issue-path">
                Uncommitted work is in the stash "{run.stash}". Restore it with git stash apply.
              </dd>
            </div>
          )}
          <div>
            <dt>Session</dt>
            <dd className="issue-path">{run.sessionId}</dd>
          </div>
          <div>
            <dt>Prompt</dt>
            <dd className="issue-path">{run.prompt}</dd>
          </div>
        </dl>
      </header>

      <section aria-labelledby="phases-title">
        <h4 id="phases-title" className="section-title">Phases</h4>
        <ol className="phases">
          {phases.map((p) => (
            <li key={p.id}>
              <Lamp tone={p.status === "running" ? "running" : p.status === "done" ? "ready" : "stop"} />
              <span className="phase-name">{p.name}</span>
              <span className="phase-time">
                {fmtDuration((p.endedAt ? Date.parse(p.endedAt) : now) - Date.parse(p.startedAt))}
              </span>
            </li>
          ))}
        </ol>
      </section>

      <section aria-labelledby="events-title">
        <h4 id="events-title" className="section-title">
          What the agent did <span className="lane-count">{plural(events.filter((e) => e.event.kind === "tool_use").length, "tool call")}</span>
        </h4>
        <Timeline events={events} />
        {run.status === "running" && <p className="empty">Waiting for the agent…</p>}
      </section>
    </article>
  );
}

function Timeline({ events }: { events: StoredEvent[] }) {
  const results = new Map<string, Extract<AgentEvent, { kind: "tool_result" }>>();
  for (const e of events) if (e.event.kind === "tool_result") results.set(e.event.toolUseId, e.event);

  // Several hooks of the same name in a row read as one line with a count.
  const hookRepeats = new Map<number, number>();
  let lead = null as { id: number; key: string } | null;
  for (const { id, event: e } of events) {
    if (e.kind === "hook" && e.stage === "started") continue;
    const key = e.kind === "hook" ? `${e.name}|${e.outcome}` : null;
    if (key && lead?.key === key) {
      hookRepeats.set(lead.id, (hookRepeats.get(lead.id) ?? 1) + 1);
      hookRepeats.set(id, 0);
    } else {
      lead = key ? { id, key } : null;
    }
  }

  return (
    <ol className="timeline">
      {events.map(({ id, event: e }) => {
        switch (e.kind) {
          case "init":
            return (
              <li key={id} className="tl-note">
                Session started on {e.model}, permission mode {e.permissionMode}.
              </li>
            );
          case "hook": {
            const n = hookRepeats.get(id) ?? 1;
            return e.stage === "response" && n > 0 ? (
              <li key={id} className="tl-note">
                {e.name} hook{n > 1 ? ` ×${n}` : ""}: {e.outcome ?? "done"}
              </li>
            ) : null;
          }
          case "tool_use": {
            const r = results.get(e.id);
            return (
              <li key={id} className={r?.isError ? "tl-tool tl-error" : "tl-tool"}>
                <details>
                  <summary>
                    <span className="tl-tool-name">{e.name}</span> <span className="tl-tool-summary">{e.summary}</span>
                    {!r && <span className="tl-pending"> running</span>}
                  </summary>
                  <pre>{r ? r.summary || "(no output)" : "No result yet."}</pre>
                </details>
              </li>
            );
          }
          case "text":
            return (
              <li key={id} className="tl-text">
                {e.text}
              </li>
            );
          case "result":
            return (
              <li key={id} className={e.ok ? "tl-result" : "tl-result tl-error"}>
                {e.ok ? "Agent finished" : `Agent stopped: ${e.subtype}`}
                {e.durationMs !== null && ` after ${fmtDuration(e.durationMs)}`}.
              </li>
            );
          default:
            return null;
        }
      })}
    </ol>
  );
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function lastCost(events: StoredEvent[]): number | null {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!.event;
    if (e.kind === "result") return e.costUsd;
  }
  return null;
}

/** Ticks once a second while `on`, so elapsed times move. */
function useNow(on: boolean): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return on ? now : Date.now();
}
