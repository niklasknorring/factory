import { fmtList, fmtNumber, statusLabel, waitingOrder, type BacklogPlan, type PlannedIssue } from "./api.ts";
import { Lamp } from "./Lamp.tsx";
import { linkTo, type Place } from "./nav.ts";
import { RunButton } from "./RunButton.tsx";
import { DrainPanel } from "./DrainPanel.tsx";
import type { DrainView } from "./api.ts";

type Go = (p: Place) => void;

export function Board({
  target,
  plan,
  go,
  canRun,
  running,
  drain,
  agent,
  pushable,
}: {
  target: string;
  plan: BacklogPlan;
  go: Go;
  canRun: boolean;
  /** The issue a run is working on now, if any. */
  running: string | null;
  /** The running drain, or the last one. */
  drain: DrainView | null;
  /** The agent the issue loop runs on. */
  agent: string;
  /** The target's contract opts in to pushing. */
  pushable: boolean;
}) {
  const byPath = new Map(plan.issues.map((i) => [i.path, i]));
  const order = waitingOrder(plan, running);
  const next = order.slice(0, 5).map((p) => byPath.get(p)!);
  const open = (i: PlannedIssue) => linkTo({ target, view: "board", issue: i.path }, go);

  return (
    <>
      <ul className="summary" aria-label="Issues per status">
        {plan.lanes.map((l) => (
          <li key={l.status ?? "none"}>
            <Lamp tone={laneTone(l.issues)} />
            <span className="summary-count">{l.issues.length}</span> {statusLabel(l.status).toLowerCase()}
          </li>
        ))}
      </ul>

      <div className="board-top">
      <section className="next" aria-labelledby="next-title">
        <h3 id="next-title">Next up</h3>
        {next.length === 0 ? (
          <p className="empty">Nothing can run right now: no ready issue has all its dependencies done.</p>
        ) : (
          <ol>
            {next.map((i) => (
              <li key={i.path}>
                <a className="quiet-link" {...open(i)}>
                  <span className="issue-number">{fmtNumber(i)}</span> {i.title}
                </a>
                <span className="next-feature">{i.feature}</span>
              </li>
            ))}
          </ol>
        )}
      </section>

      <DrainPanel target={target} plan={plan} drain={drain} agent={agent} canStart={canRun} pushable={pushable} go={go} />
      </div>

      <div className="lanes">
        {plan.lanes.map((lane) => (
          <section className="lane" key={lane.status ?? "none"} data-tone={laneTone(lane.issues)} aria-label={`${statusLabel(lane.status)}, ${lane.issues.length}`}>
            <h3 className="lane-heading">
              {statusLabel(lane.status)} <span className="lane-count">{lane.issues.length}</span>
            </h3>
            {groupByFeature(lane.issues).map(([feature, issues]) => (
              <div className="feature" key={feature}>
                <h4 className="feature-name">{feature || "(no feature)"}</h4>
                <ul className="cards">
                  {issues.map((i) => (
                    <Card
                      key={i.path}
                      issue={i}
                      next={i.path === order[0]}
                      running={i.path === running}
                      link={open(i)}
                      run={canRun && i.pick.state === "pickable" ? <RunButton target={target} issue={i.path} go={go} compact pushable={pushable} /> : null}
                    />
                  ))}
                </ul>
              </div>
            ))}
          </section>
        ))}
      </div>
    </>
  );
}

function Card({
  issue,
  next,
  running,
  link,
  run,
}: {
  issue: PlannedIssue;
  next: boolean;
  running: boolean;
  link: ReturnType<typeof linkTo>;
  run: React.ReactNode;
}) {
  const { pick } = issue;
  return (
    <li className="card" data-tone={running ? "running" : issue.tone}>
      <div className="card-title">
        <Lamp tone={running ? "running" : issue.tone} />
        <span className="issue-number">{fmtNumber(issue)}</span>
        {/* The link stretches over the whole card (see .card-link::after). */}
        <a className="card-link" {...link}>
          {issue.title}
        </a>
      </div>
      {(next || running || run || pick.state === "blocked" || issue.statusDate || (!issue.hasAcceptance && issue.tone === "ready")) && (
        <p className="card-meta">
          {running && <span className="tag-running">Running now</span>}
          {next && <span className="tag-next">Runs next</span>}
          {pick.state === "blocked" && pick.waitingOn.length > 0 && <span>Blocked by {fmtList(pick.waitingOn)}</span>}
          {pick.state === "blocked" && pick.missing.length > 0 && (
            <span className="warn">Depends on {fmtList(pick.missing)}, which doesn't exist</span>
          )}
          {issue.statusDate && <span>{issue.statusDate}</span>}
          {!issue.hasAcceptance && issue.tone === "ready" && <span>No acceptance section</span>}
          {run}
        </p>
      )}
    </li>
  );
}

function laneTone(issues: PlannedIssue[]) {
  return issues.find((i) => i.tone !== "idle")?.tone ?? "idle";
}

export function groupByFeature(issues: PlannedIssue[]): [string, PlannedIssue[]][] {
  const m = new Map<string, PlannedIssue[]>();
  for (const i of issues) m.set(i.feature, [...(m.get(i.feature) ?? []), i]);
  return [...m.entries()];
}
