import { useEffect, useState } from "react";
import { load, type BacklogPlan, type Load, type TargetView } from "./api.ts";
import { Board } from "./Board.tsx";
import { IssuePage } from "./IssuePage.tsx";
import { Problem } from "./Problem.tsx";
import { Queue } from "./Queue.tsx";
import { linkTo, type Place } from "./nav.ts";

/** The selected target's area: tabs, then the board, your queue, or one issue. */
export function TargetArea({
  target,
  place,
  go,
  version,
}: {
  target: TargetView | null;
  place: Place;
  go: (p: Place) => void;
  /** Changes when the backlog changed on disk. */
  version: number;
}) {
  const [plan, setPlan] = useState<Load<BacklogPlan>>({ state: "loading" });
  const ready = !!target?.reachable && target.contract?.state === "valid";

  // A new target shows "Reading…"; a refresh of the same target swaps data in place, without a flash.
  useEffect(() => {
    if (!target || !ready) return;
    setPlan({ state: "loading" });
  }, [target?.name, ready]);

  useEffect(() => {
    if (!target || !ready) return;
    let live = true;
    load<BacklogPlan>(`/api/targets/${encodeURIComponent(target.name)}/backlog`).then((p) => live && setPlan(p));
    return () => {
      live = false;
    };
  }, [target?.name, ready, version]);

  if (!target) {
    return (
      <main className="main">
        <p className="empty">Choose a target to see its backlog.</p>
      </main>
    );
  }

  const queueCount = plan.state === "ready" ? plan.data.yourQueue.length : null;
  const at = (view: Place["view"]): Place => ({ target: target.name, view, issue: null });

  return (
    <main className="main" aria-labelledby="target-title">
      <header className="main-header">
        <h2 id="target-title" className="target-title">
          {target.name}
        </h2>
        {ready && (
          <nav className="tabs" aria-label="Views">
            <a {...linkTo(at("board"), go)} aria-current={place.view === "board" && !place.issue ? "page" : undefined}>
              Board
            </a>
            <a {...linkTo(at("queue"), go)} aria-current={place.view === "queue" && !place.issue ? "page" : undefined}>
              Your queue{queueCount !== null && <span className="tab-count">{queueCount}</span>}
            </a>
          </nav>
        )}
      </header>

      {!ready ? (
        <NotReady target={target} />
      ) : plan.state === "loading" ? (
        <p className="empty">Reading the backlog…</p>
      ) : plan.state === "error" ? (
        <Problem title="The backlog can't be read" errors={plan.errors} />
      ) : place.issue ? (
        <IssuePage target={target.name} path={place.issue} plan={plan.data} back={at(place.view)} go={go} version={version} />
      ) : place.view === "queue" ? (
        <Queue target={target.name} plan={plan.data} go={go} />
      ) : (
        <Board target={target.name} plan={plan.data} go={go} />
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
