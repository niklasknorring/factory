import { fmtNumber, statusLabel, type BacklogPlan } from "./api.ts";
import { groupByFeature } from "./Board.tsx";
import { Lamp } from "./Lamp.tsx";
import { linkTo, type Place } from "./nav.ts";

/** Issues waiting on the owner: the contract's human statuses, across features. */
export function Queue({ target, plan, go }: { target: string; plan: BacklogPlan; go: (p: Place) => void }) {
  const byPath = new Map(plan.issues.map((i) => [i.path, i]));
  const issues = plan.yourQueue.map((p) => byPath.get(p)!);

  if (issues.length === 0) {
    return <p className="empty">Nothing is waiting on you. Issues the agent can't do, or that need triage, land here.</p>;
  }

  return (
    <div className="queue">
      <p className="queue-intro">
        {issues.length === 1 ? "One issue is" : `${issues.length} issues are`} waiting on you.
      </p>
      {groupByFeature(issues).map(([feature, list]) => (
        <section key={feature} className="queue-feature" aria-labelledby={`q-${feature}`}>
          <h3 id={`q-${feature}`} className="feature-name">
            {feature || "(no feature)"}
          </h3>
          <ul className="queue-list">
            {list.map((i) => (
              <li key={i.path}>
                <Lamp tone={i.tone} />
                <span className="issue-number">{fmtNumber(i)}</span>
                <a className="quiet-link" {...linkTo({ target, view: "queue", issue: i.path }, go)}>
                  {i.title}
                </a>
                <span className="queue-status">{statusLabel(i.status)}</span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
