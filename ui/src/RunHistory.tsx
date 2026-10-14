import { useEffect, useState } from "react";
import { agentLabel, fmtDuration, fmtUsage, load, runStatusView, type BacklogPlan, type Load, type RunSummary } from "./api.ts";
import { Lamp } from "./Lamp.tsx";
import { Problem } from "./Problem.tsx";
import { linkTo, type Place } from "./nav.ts";

/** Past and current runs of a target (or of one issue), newest first. Rows open the run page. */
export function RunHistory({
  target,
  issue,
  plan,
  signal,
  from,
  go,
}: {
  target: string;
  /** Only this issue's runs; the issue column is then left out. */
  issue?: string;
  plan: BacklogPlan | null;
  /** Changes whenever a run changed. */
  signal: number;
  /** Where the run page's back link returns to. */
  from: Place;
  go: (p: Place) => void;
}) {
  const [runs, setRuns] = useState<Load<RunSummary[]>>({ state: "loading" });

  useEffect(() => {
    let live = true;
    const q = issue ? `?issue=${encodeURIComponent(issue)}` : "";
    load<RunSummary[]>(`/api/targets/${encodeURIComponent(target)}/runs${q}`).then((r) => live && setRuns(r));
    return () => {
      live = false;
    };
  }, [target, issue, signal]);

  if (runs.state === "loading") return <p className="empty">Reading the history…</p>;
  if (runs.state === "error") return <Problem title="The history can't be read" errors={runs.errors} />;
  if (runs.data.length === 0) {
    return <p className="empty">{issue ? "This issue has not been run yet." : "No runs yet. Start one with Run on a ready issue."}</p>;
  }

  const title = (path: string) => plan?.issues.find((i) => i.path === path)?.title ?? path.split("/").pop();

  return (
    <div className="history-wrap">
      <table className="history">
        <caption className="visually-hidden">{issue ? "Runs of this issue" : "Runs, newest first"}</caption>
        <thead>
          <tr>
            <th scope="col">Started</th>
            {!issue && <th scope="col">Issue</th>}
            <th scope="col">Outcome</th>
            <th scope="col" className="num">
              Time
            </th>
            <th scope="col">Agent</th>
            <th scope="col" className="num">
              Usage
            </th>
            <th scope="col" className="num">
              Corrections
            </th>
            <th scope="col">Commit</th>
          </tr>
        </thead>
        <tbody>
          {runs.data.map((r) => {
            // A preflight refusal never touched the target: "not started" is closer to the truth than "failed".
            const s = r.error?.startsWith("preflight:") ? { tone: "idle" as const, label: "Not started" } : runStatusView(r.status);
            const end = r.endedAt ? Date.parse(r.endedAt) : Date.now();
            const work = r.commits.find((c) => !/^\w+ chore\((backlog|issue-loop|factory)\)/.test(c)) ?? r.commits[0];
            const open = linkTo({ ...from, run: r.id }, go);
            return (
              <tr key={r.id}>
                <td>
                  <a className="quiet-link" {...open}>
                    {fmtStarted(r.startedAt)}
                  </a>
                </td>
                {!issue && <td className="history-issue">{title(r.issue)}</td>}
                <td>
                  <span className="history-status">
                    <Lamp tone={s.tone} /> {s.label}
                  </span>
                  {r.error && r.status !== "done" && (
                    <span className="history-why">{r.error.replace(/^preflight: /, "").split(";")[0]}</span>
                  )}
                </td>
                <td className="num">{fmtDuration(end - Date.parse(r.startedAt))}</td>
                <td>{agentLabel(r.agent)}</td>
                <td className="num">{fmtUsage(r.usage)}</td>
                <td className="num">{r.corrections || "—"}</td>
                <td className="history-commit" title={r.commits.join("\n")}>
                  {work ? work.split(" ")[0] : "—"}
                  {r.commits.length > 1 && <span className="hint"> +{r.commits.length - 1}</span>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function fmtStarted(iso: string): string {
  const d = new Date(iso);
  const today = new Date().toDateString() === d.toDateString();
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return today ? `Today ${time}` : `${d.toLocaleDateString([], { day: "numeric", month: "short" })} ${time}`;
}
