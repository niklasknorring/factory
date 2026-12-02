import { useEffect, useRef, useState } from "react";
import {
  agentLabel,
  agentUsageUnit,
  fmtDuration,
  fmtUsage,
  resultUsage,
  type Usage,
  load,
  type AgentEvent,
  type BacklogPlan,
  type Phase,
  type StoredGate,
  type RunEvents,
  runStatusView,
  type RunView,
  type StoredEvent,
} from "./api.ts";
import { Lamp } from "./Lamp.tsx";
import { Problem } from "./Problem.tsx";
import { StopButton } from "./StopButton.tsx";
import { Denials } from "./Denials.tsx";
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
      Back to{" "}
      {back.issue
        ? "the issue"
        : { inbox: "the inbox", queue: "your queue", runs: "the run history", board: "the board", new: "the new issue", push: "the push page", skills: "the skills", bootstrap: "the new project", "project-chat": "the project chat", run: "the app" }[back.view]}
    </a>
  );
  if (error) return <>{backLink}<Problem title="This run can't be shown" errors={error} /></>;
  if (!view) return <>{backLink}<p className="empty">Opening the run…</p></>;

  const { run, phases } = view;
  const issue = plan?.issues.find((i) => i.path === run.issue);
  const ended = run.endedAt ? Date.parse(run.endedAt) : now;
  const { tone, long: statusText } = runStatusView(run.status);
  // The same refusal can recur in a correction; list each tool call once.
  const denials = [
    ...new Map(
      events
        .flatMap((e) => (e.event.kind === "result" ? e.event.permissionDenials ?? [] : []))
        .map((d) => [`${d.tool}\u0000${d.summary}`, d] as const),
    ).values(),
  ];
  const currentPhase = phases.at(-1);
  // Date.now(), not the ticking `now`: the tick can lag behind the agent's last output.
  const stalledFor = view.live?.stalled && view.live.lastOutputAt ? Date.now() - Date.parse(view.live.lastOutputAt) : null;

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
          {denials.length > 0 && (
            <div>
              <dt>Denied</dt>
              <dd className="denials-cell">
                <Denials target={run.target} loop={run.loop} agent={run.agent} denials={denials} running={run.status === "running"} />
              </dd>
            </div>
          )}
          <div>
            <dt>Time</dt>
            <dd>{fmtDuration(ended - Date.parse(run.startedAt))}</dd>
          </div>
          <div>
            <dt>Agent</dt>
            <dd>
              {agentLabel(run.agent)}
              {model(events) ? `, ${model(events)}` : ""}
            </dd>
          </div>
          <UsageFact usage={run.usage ?? lastUsage(events)} unit={agentUsageUnit(run.agent)} turns={run.turns} />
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
              <span className="phase-name">{PHASE_NAMES[p.name] ?? p.name}</span>
              <span className="phase-time">
                {fmtDuration((p.endedAt ? Date.parse(p.endedAt) : now) - Date.parse(p.startedAt))}
              </span>
            </li>
          ))}
        </ol>
      </section>

      {stalledFor !== null && (
        <p className="stall" role="status">
          No output from the agent for {fmtDuration(stalledFor)}. It may be running a long command, or it may be stuck.
          Stop it if it doesn't recover.
        </p>
      )}
      {run.status === "running" && currentPhase?.name === "stop-hook" && (
        <p className="hint">The agent is done; the target's Stop hook is running. This can take a while.</p>
      )}

      {view.gates.length > 0 && <Checks gates={view.gates} />}

      <section aria-labelledby="events-title">
        <h4 id="events-title" className="section-title">
          What the agent did <span className="lane-count">{plural(events.filter((e) => e.event.kind === "tool_use").length, "tool call")}</span>
        </h4>
        <Timeline events={events} phases={phases} />
        {run.status === "running" && currentPhase?.name !== "stop-hook" && currentPhase?.name !== "verify" && (
          <p className="empty">Waiting for the agent…</p>
        )}
      </section>
    </article>
  );
}

const PHASE_NAMES: Record<string, string> = {
  preflight: "Preflight",
  agent: "Agent",
  "stop-hook": "Stop hook",
  verify: "Checks",
  correct: "Correction",
  escalate: "Escalation",
};

const GATE_NAMES: Record<string, string> = {
  envelope_present: "Result block",
  commit_exists: "New commit",
  status_is: "Issue status",
  tree_clean: "Clean working tree",
  envelope_matches_diff: "Claimed files match the diff",
  gate_passes: "Gate command",
  question_written: "Question written",
};

/** What the factory checked, per attempt. The agent's report is only a claim; these decide. */
function Checks({ gates }: { gates: StoredGate[] }) {
  const attempts = [...new Set(gates.map((g) => g.attempt))];
  return (
    <section aria-labelledby="checks-title">
      <h4 id="checks-title" className="section-title">
        Checks
      </h4>
      {attempts.map((a) => (
        <div key={a} className="checks">
          {attempts.length > 1 && <h5 className="checks-attempt">{a === 0 ? "First check" : "After correction"}</h5>}
          <ul>
            {gates
              .filter((g) => g.attempt === a)
              .map((g) => {
                const [first, ...rest] = g.detail.split("\n");
                return (
                  <li key={g.id} className={g.passed ? "check" : "check check-failed"}>
                    <Lamp tone={g.passed ? "ready" : "stop"} />
                    <span className="check-name" title={g.name}>
                      {GATE_NAMES[g.name] ?? g.name}
                    </span>
                    <span className="check-detail">
                      {first}
                      {rest.some((l) => l.trim()) && (
                        <details>
                          <summary>Output</summary>
                          <pre>{rest.join("\n").trim()}</pre>
                        </details>
                      )}
                    </span>
                  </li>
                );
              })}
          </ul>
        </div>
      ))}
    </section>
  );
}

function Timeline({ events, phases }: { events: StoredEvent[]; phases: Phase[] }) {
  const phaseName = new Map(phases.map((p) => [p.id, p.name]));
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

  let lastPhase: number | null = null;
  return (
    <ol className="timeline">
      {events.map(({ id, phaseId, event: e }) => {
        // Mark where a correction starts: same session, new instructions.
        const startsCorrection = phaseId !== lastPhase && phaseName.get(phaseId ?? -1) === "correct";
        lastPhase = phaseId;
        const row = renderEvent(id, e, results, hookRepeats);
        return startsCorrection ? (
          <li key={`c${id}`} className="tl-phase">
            Correction: the agent was sent the failed checks and asked to fix them.
            <ol className="timeline">{row}</ol>
          </li>
        ) : (
          row
        );
      })}
    </ol>
  );
}

function renderEvent(
  id: number,
  e: AgentEvent,
  results: Map<string, Extract<AgentEvent, { kind: "tool_result" }>>,
  hookRepeats: Map<number, number>,
) {
        switch (e.kind) {
          case "init":
            return (
              <li key={id} className="tl-note">
                Session started on {e.model}
                {e.permissionMode ? `, permission mode ${e.permissionMode}` : ""}.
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
                {(e.permissionDenials?.length ?? 0) > 0 &&
                  ` ${plural(e.permissionDenials.length, "tool call")} denied permission.`}
              </li>
            );
          default:
            return null;
        }
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function lastUsage(events: StoredEvent[]): Usage | null {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!.event;
    if (e.kind === "result") return resultUsage(e);
  }
  return null;
}

function model(events: StoredEvent[]): string {
  const init = events.find((e) => e.event.kind === "init")?.event;
  return init?.kind === "init" ? init.model : "";
}

/** Dollars are what the tokens would cost on the API; premium requests are what Copilot counts against the plan. */
function UsageFact({ usage, unit, turns }: { usage: Usage | null; unit: Usage["unit"]; turns: number | null }) {
  const usd = (usage?.unit ?? unit) === "usd";
  return (
    <div>
      <dt>{usd ? "Cost" : "Usage"}</dt>
      <dd
        title={
          usd
            ? "What the same tokens would cost on the API. On a Claude plan this counts toward usage limits instead."
            : "Premium requests, as GitHub Copilot counts them against your plan's allowance."
        }
      >
        {fmtUsage(usage)}
        {usd && usage ? " API-equivalent" : ""}
        {turns !== null ? `, ${turns} turns` : ""}
      </dd>
    </div>
  );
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
