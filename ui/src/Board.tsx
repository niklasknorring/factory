import { useEffect, useState } from "react";
import { load, statusLabel, type BacklogPlan, type Load, type PlannedIssue, type TargetView } from "./api.ts";
import { Lamp } from "./Lamp.tsx";

export function Board({ target }: { target: TargetView | null }) {
  const [plan, setPlan] = useState<Load<BacklogPlan>>({ state: "loading" });
  const ready = target?.reachable && target.contract?.state === "valid";

  useEffect(() => {
    if (!target || !ready) return;
    let live = true;
    setPlan({ state: "loading" });
    load<BacklogPlan>(`/api/targets/${encodeURIComponent(target.name)}/backlog`).then((p) => live && setPlan(p));
    return () => {
      live = false;
    };
  }, [target?.name, ready]);

  if (!target) {
    return (
      <main className="board">
        <p className="empty">Choose a target to see its backlog.</p>
      </main>
    );
  }

  return (
    <main className="board" aria-labelledby="board-title">
      <h2 id="board-title" className="board-heading">
        {target.name}
      </h2>
      {!ready ? (
        <NotReady target={target} />
      ) : plan.state === "loading" ? (
        <p className="empty">Reading the backlog…</p>
      ) : plan.state === "error" ? (
        <Problem title="The backlog can't be read" errors={plan.errors} />
      ) : (
        <Backlog plan={plan.data} />
      )}
    </main>
  );
}

function NotReady({ target }: { target: TargetView }) {
  if (!target.reachable) {
    return <Problem title="The target folder doesn't exist" errors={[`Check the path in factory.json: ${target.path}`]} />;
  }
  if (target.contract?.state === "invalid") {
    return <Problem title="factory.config.json has problems" errors={target.contract.errors} />;
  }
  return (
    <p className="empty">
      Add a factory.config.json to {target.path} to show its backlog here. The factory's README describes the format.
    </p>
  );
}

function Problem({ title, errors }: { title: string; errors: string[] }) {
  return (
    <section className="problem" role="alert">
      <h3>{title}</h3>
      <ul>
        {errors.map((e) => (
          <li key={e}>{e}</li>
        ))}
      </ul>
    </section>
  );
}

function Backlog({ plan }: { plan: BacklogPlan }) {
  const byPath = new Map(plan.issues.map((i) => [i.path, i]));
  const next = plan.pickOrder.slice(0, 5).map((p) => byPath.get(p)!);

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

      <section className="next" aria-labelledby="next-title">
        <h3 id="next-title">Next up</h3>
        {next.length === 0 ? (
          <p className="empty">Nothing can run right now: no ready issue has all its dependencies done.</p>
        ) : (
          <ol>
            {next.map((i) => (
              <li key={i.path}>
                <span className="issue-number">{fmtNumber(i)}</span> {i.title}
                <span className="next-feature">{i.feature}</span>
              </li>
            ))}
          </ol>
        )}
      </section>

      <div className="lanes">
        {plan.lanes.map((lane) => (
          <section className="lane" key={lane.status ?? "none"} aria-label={`${statusLabel(lane.status)}, ${lane.issues.length}`}>
            <h3 className="lane-heading">
              {statusLabel(lane.status)} <span className="lane-count">{lane.issues.length}</span>
            </h3>
            {groupByFeature(lane.issues).map(([feature, issues]) => (
              <div className="feature" key={feature}>
                <h4 className="feature-name">{feature || "(no feature)"}</h4>
                <ul className="cards">
                  {issues.map((i) => (
                    <Card key={i.path} issue={i} next={i.path === plan.pickOrder[0]} />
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

function Card({ issue, next }: { issue: PlannedIssue; next: boolean }) {
  const { pick } = issue;
  return (
    <li className="card" title={issue.path}>
      <div className="card-title">
        <Lamp tone={issue.tone} />
        <span className="issue-number">{fmtNumber(issue)}</span>
        <span>{issue.title}</span>
      </div>
      {(next || pick.state === "blocked" || issue.statusDate || !issue.hasAcceptance) && (
        <p className="card-meta">
          {next && <span className="tag tag-next">Runs next</span>}
          {pick.state === "blocked" && pick.waitingOn.length > 0 && <span>Blocked by {list(pick.waitingOn)}</span>}
          {pick.state === "blocked" && pick.missing.length > 0 && (
            <span className="warn">Depends on {list(pick.missing)}, which doesn't exist</span>
          )}
          {issue.statusDate && <span>{issue.statusDate}</span>}
          {!issue.hasAcceptance && issue.tone === "ready" && <span>No acceptance section</span>}
        </p>
      )}
    </li>
  );
}

function laneTone(issues: PlannedIssue[]) {
  return issues.find((i) => i.tone !== "idle")?.tone ?? "idle";
}

function groupByFeature(issues: PlannedIssue[]): [string, PlannedIssue[]][] {
  const m = new Map<string, PlannedIssue[]>();
  for (const i of issues) m.set(i.feature, [...(m.get(i.feature) ?? []), i]);
  return [...m.entries()];
}

const fmtNumber = (i: PlannedIssue) => (i.number === null ? "—" : String(i.number).padStart(2, "0"));
const list = (ns: number[]) => ns.map((n) => String(n).padStart(2, "0")).join(", ");
