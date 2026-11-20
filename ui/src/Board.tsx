import { useEffect, useState } from "react";
import {
  byNewestFinished,
  fmtAgo,
  fmtFinishedFull,
  fmtFinishedTime,
  fmtList,
  fmtNumber,
  finishedMs,
  groupFinished,
  justFinished,
  statusLabel,
  waitingOrder,
  type BacklogPlan,
  type PlannedIssue,
} from "./api.ts";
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
  const now = useNow();
  const cardFor = (i: PlannedIssue, finished?: Finished) => (
    <Card
      key={i.path}
      issue={i}
      next={i.path === order[0]}
      running={i.path === running}
      link={open(i)}
      finished={finished}
      run={canRun && i.pick.state === "pickable" ? <RunButton target={target} issue={i.path} go={go} compact pushable={pushable} /> : null}
    />
  );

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
            {lane.issues.length > 0 && lane.issues.every((i) => i.tone === "done") ? (
              <DoneLane issues={lane.issues} now={now} card={cardFor} />
            ) : (
              groupByFeature(lane.issues).map(([feature, issues]) => (
                <div className="feature" key={feature}>
                  <h4 className="feature-name">{feature || "(no feature)"}</h4>
                  <ul className="cards">{issues.map((i) => cardFor(i))}</ul>
                </div>
              ))
            )}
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
  finished,
}: {
  issue: PlannedIssue;
  next: boolean;
  running: boolean;
  link: ReturnType<typeof linkTo>;
  run: React.ReactNode;
  finished?: Finished | undefined;
}) {
  const { pick } = issue;
  return (
    <li className="card" data-tone={running ? "running" : issue.tone} data-fresh={finished?.fresh ? "" : undefined}>
      <div className="card-title">
        <Lamp tone={running ? "running" : issue.tone} />
        <span className="issue-number">{fmtNumber(issue)}</span>
        {/* The link stretches over the whole card (see .card-link::after). */}
        <a className="card-link" {...link}>
          {issue.title}
        </a>
      </div>
      {(next || running || run || finished || pick.state === "blocked" || issue.statusDate || (!issue.hasAcceptance && issue.tone === "ready")) && (
        <p className="card-meta">
          {running && <span className="tag-running">Running now</span>}
          {next && <span className="tag-next">Runs next</span>}
          {pick.state === "blocked" && pick.waitingOn.length > 0 && <span>Blocked by {fmtList(pick.waitingOn)}</span>}
          {pick.state === "blocked" && pick.missing.length > 0 && (
            <span className="warn">Depends on {fmtList(pick.missing)}, which doesn't exist</span>
          )}
          {finished ? <span className={finished.fresh ? "tag-fresh" : undefined}>{finished.label}</span> : issue.statusDate && <span>{issue.statusDate}</span>}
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

/** What a done card says about when it finished, and whether it is fresh enough to stand out. */
type Finished = { label: string; fresh: boolean };

type DoneOrder = "newest" | "feature";
const ORDER_KEY = "factory.doneOrder";

function readOrder(): DoneOrder {
  try {
    return localStorage.getItem(ORDER_KEY) === "feature" ? "feature" : "newest";
  } catch {
    return "newest";
  }
}

/** The clock, re-read every minute so "2 h ago" and the day headings stay true on a long-open board. */
function useNow(everyMs = 60_000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), everyMs);
    return () => clearInterval(t);
  }, [everyMs]);
  return now;
}

/**
 * The Done lane grows without end, so it leads with what just finished: day groups, newest first,
 * with the last 24 hours marked and anything older than a week folded away. "By feature" restores
 * the grouping the other lanes use.
 */
function DoneLane({ issues, now, card }: { issues: PlannedIssue[]; now: Date; card: (i: PlannedIssue, f?: Finished) => React.ReactNode }) {
  const [order, setOrder] = useState<DoneOrder>(readOrder);
  const choose = (o: DoneOrder) => {
    setOrder(o);
    try {
      localStorage.setItem(ORDER_KEY, o);
    } catch {
      /* private mode: the choice just doesn't stick */
    }
  };

  const finishedOf = (i: PlannedIssue): Finished | undefined => {
    const fresh = justFinished(i, now);
    if (fresh) return { label: `Finished ${fmtAgo(now.getTime() - finishedMs(i)!)}`, fresh };
    const text = order === "newest" ? fmtFinishedTime(i) : fmtFinishedFull(i);
    return text ? { label: text, fresh } : undefined;
  };

  return (
    <>
      <div className="seg" role="group" aria-label="Order of done issues">
        <button type="button" aria-pressed={order === "newest"} onClick={() => choose("newest")}>
          Newest first
        </button>
        <button type="button" aria-pressed={order === "feature"} onClick={() => choose("feature")}>
          By feature
        </button>
      </div>
      {order === "feature" ? (
        groupByFeature(issues).map(([feature, list]) => (
          <div className="feature" key={feature}>
            <h4 className="feature-name">{feature || "(no feature)"}</h4>
            <ul className="cards">{[...list].sort(byNewestFinished).map((i) => card(i, finishedOf(i)))}</ul>
          </div>
        ))
      ) : (
        groupFinished(issues, now).map((g) =>
          g.folded ? (
            <details className="feature fold" key={g.key}>
              <summary className="feature-name">
                {g.label} <span className="lane-count">{g.issues.length}</span>
              </summary>
              <ul className="cards">{g.issues.map((i) => card(i, finishedOf(i)))}</ul>
            </details>
          ) : (
            <div className="feature" key={g.key}>
              <h4 className="feature-name">
                {g.label} <span className="lane-count">{g.issues.length}</span>
              </h4>
              <ul className="cards">{g.issues.map((i) => card(i, finishedOf(i)))}</ul>
            </div>
          ),
        )
      )}
    </>
  );
}
