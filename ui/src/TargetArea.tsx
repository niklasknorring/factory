import { useEffect, useState } from "react";
import { load, type BacklogPlan, type Load, type TargetView } from "./api.ts";
import { Board } from "./Board.tsx";
import { IssuePage } from "./IssuePage.tsx";
import { Problem } from "./Problem.tsx";
import { Queue } from "./Queue.tsx";
import { Inbox } from "./Inbox.tsx";
import { RunHistory } from "./RunHistory.tsx";
import { RunPage } from "./RunPage.tsx";
import { NewIssuePage } from "./NewIssuePage.tsx";
import { PushPage } from "./PushPage.tsx";
import { BranchBar } from "./BranchBar.tsx";
import type { PushView } from "./api.ts";
import { linkTo, type Place } from "./nav.ts";

/** The selected target's area: tabs, then the board, your queue, or one issue. */
export function TargetArea({
  target,
  place,
  go,
  version,
  runSignal,
  chatSignal,
}: {
  target: TargetView | null;
  place: Place;
  go: (p: Place, mode?: "push" | "replace") => void;
  /** Changes when the backlog changed on disk. */
  version: number;
  /** Changes when any run changed. */
  runSignal: number;
  /** Changes when the open issue's chat changed. */
  chatSignal: number;
}) {
  const [plan, setPlan] = useState<Load<BacklogPlan>>({ state: "loading" });
  // Commits the remote doesn't have, for the Push tab's count. Local git only; the page itself asks the remote.
  const [toPush, setToPush] = useState<number | null>(null);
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

  useEffect(() => {
    if (!target?.pushable) return setToPush(null);
    let live = true;
    load<PushView>(`/api/targets/${encodeURIComponent(target.name)}/push`).then((p) => live && setToPush(p.state === "ready" ? p.data.ahead.length : null));
    return () => {
      live = false;
    };
  }, [target?.name, target?.pushable, target?.pushing, version, runSignal]);

  if (!target) {
    return (
      <main className="main">
        <p className="empty">Choose a target to see its backlog.</p>
      </main>
    );
  }

  const queueCount = plan.state === "ready" ? plan.data.yourQueue.length : null;
  const inboxCount = plan.state === "ready" ? plan.data.inbox.length : null;
  const at = (view: Place["view"]): Place => ({ target: target.name, view, issue: null });
  // Run buttons show only when nothing is running, draining or pushing on this target.
  const draining = !!target.drain && target.drain.state !== "stopped";
  const canRun = !target.activeRun && !target.pushing && !draining;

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
            <a {...linkTo(at("inbox"), go)} aria-current={place.view === "inbox" && !place.issue ? "page" : undefined}>
              Inbox{inboxCount !== null && <span className={inboxCount ? "tab-count tab-count-stop" : "tab-count"}>{inboxCount}</span>}
            </a>
            <a {...linkTo(at("runs"), go)} aria-current={place.view === "runs" && !place.issue ? "page" : undefined}>
              Runs
            </a>
            <a {...linkTo(at("new"), go)} aria-current={place.view === "new" && !place.issue ? "page" : undefined}>
              New issue
            </a>
            {target.pushable && (
              <a {...linkTo(at("push"), go)} aria-current={place.view === "push" && !place.issue ? "page" : undefined}>
                Push{toPush !== null && <span className="tab-count">{toPush}</span>}
              </a>
            )}
          </nav>
        )}
      </header>

      {ready && target.workBranches && <BranchBar target={target.name} signal={version + runSignal} canSwitch={canRun} />}

      {place.run ? (
        <RunPage
          runId={place.run}
          plan={plan.state === "ready" ? plan.data : null}
          signal={runSignal}
          back={{ ...place, run: null }}
          go={go}
        />
      ) : !ready ? (
        <NotReady target={target} />
      ) : plan.state === "loading" ? (
        <p className="empty">Reading the backlog…</p>
      ) : plan.state === "error" ? (
        <Problem title="The backlog can't be read" errors={plan.errors} />
      ) : place.issue ? (
        <IssuePage
          target={target.name}
          path={place.issue}
          plan={plan.data}
          back={at(place.view)}
          go={go}
          version={version}
          canRun={canRun}
          pushable={!!target.pushable}
          activeRun={target.activeRun ?? null}
          runSignal={runSignal}
          chatSignal={chatSignal}
        />
      ) : place.view === "push" ? (
        <PushPage target={target.name} signal={version + runSignal} canPush={canRun} />
      ) : place.view === "new" ? (
        <NewIssuePage target={target.name} place={place} go={go} signal={chatSignal} version={version} canRun={canRun} />
      ) : place.view === "runs" ? (
        <RunHistory target={target.name} plan={plan.data} signal={runSignal} from={at("runs")} go={go} />
      ) : place.view === "inbox" ? (
        <Inbox target={target.name} version={version} canAnswer={canRun} go={go} />
      ) : place.view === "queue" ? (
        <Queue target={target.name} plan={plan.data} go={go} />
      ) : (
        <Board target={target.name} plan={plan.data} go={go} canRun={canRun} running={target.activeRun?.issue ?? null} drain={target.drain ?? null} agent={target.agent ?? "claude"} pushable={!!target.pushable} />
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
