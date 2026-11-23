import { useEffect, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  fmtList,
  fmtNumber,
  load,
  pickSentence,
  statusLabel,
  waitingOrder,
  type BacklogPlan,
  type IssueDetail,
  type Load,
} from "./api.ts";
import { Lamp } from "./Lamp.tsx";
import { Problem } from "./Problem.tsx";
import { RunButton } from "./RunButton.tsx";
import { RunHistory } from "./RunHistory.tsx";
import { TriageForm } from "./TriageForm.tsx";
import { Chat } from "./Chat.tsx";
import { linkTo, type Place } from "./nav.ts";

export function IssuePage({
  target,
  path,
  plan,
  back,
  go,
  version,
  canRun,
  pushable,
  activeRun,
  runSignal,
  chatSignal,
}: {
  target: string;
  path: string;
  plan: BacklogPlan;
  back: Place;
  go: (p: Place) => void;
  version: number;
  canRun: boolean;
  /** The target's contract opts in to pushing. */
  pushable: boolean;
  /** The target's active run, if any; it may be this issue's. */
  activeRun: { id: string; issue: string } | null;
  runSignal: number;
  chatSignal: number;
}) {
  const [detail, setDetail] = useState<Load<IssueDetail>>({ state: "loading" });

  useEffect(() => {
    setDetail({ state: "loading" });
  }, [target, path]);

  useEffect(() => {
    let live = true;
    load<IssueDetail>(
      `/api/targets/${encodeURIComponent(target)}/issue?path=${encodeURIComponent(path)}`,
    ).then((d) => live && setDetail(d));
    return () => {
      live = false;
    };
  }, [target, path, version]);

  const backLink = (
    <a className="back" {...linkTo(back, go)}>
      Back to{" "}
      {back.view === "queue"
        ? "your queue"
        : back.view === "inbox"
          ? "the inbox"
          : "the board"}
    </a>
  );

  if (detail.state === "loading")
    return (
      <>
        {backLink}
        <p className="empty">Opening the issue…</p>
      </>
    );
  if (detail.state === "error")
    return (
      <>
        {backLink}
        <Problem title="This issue can't be opened" errors={detail.errors} />
      </>
    );

  const { issue, markdown, statuses } = detail.data;
  const deps = issue.dependsOn.length
    ? `Depends on ${fmtList(issue.dependsOn)}`
    : issue.independent
      ? "Independent"
      : "No dependencies listed";

  return (
    <article className="issue issue-page" aria-labelledby="issue-title">
      <div className="issue-head">
        {backLink}
        <header className="issue-header">
          <p className="issue-feature">{issue.feature}</p>
          <h3 id="issue-title" className="issue-title">
            <span className="issue-number">{fmtNumber(issue)}</span>{" "}
            {issue.title}
          </h3>
          <dl className="issue-facts">
            <div>
              <dt>Status</dt>
              <dd>
                <Lamp tone={issue.tone} /> {statusLabel(issue.status)}
                {issue.statusDate && `, ${issue.statusDate}`}
              </dd>
            </div>
            <div>
              <dt>Dependencies</dt>
              <dd>{deps}</dd>
            </div>
            <div>
              <dt>Can it run?</dt>
              <dd className="can-run">
                {activeRun?.issue === issue.path ? (
                  <>
                    <Lamp tone="running" /> Running now.{" "}
                    <a {...linkTo({ ...back, issue: issue.path, run: activeRun.id }, go)}>Open the run</a>
                  </>
                ) : (
                  pickSentence(issue, waitingOrder(plan, activeRun?.issue)[0] === issue.path)
                )}
                {issue.pick.state === "pickable" &&
                  activeRun?.issue !== issue.path &&
                  (canRun ? (
                    <RunButton target={target} issue={issue.path} go={go} pushable={pushable} />
                  ) : (
                    <span>Another run is active on this target.</span>
                  ))}
              </dd>
            </div>
            <div>
              <dt>File</dt>
              <dd className="issue-path">{issue.path}</dd>
            </div>
          </dl>
        </header>
        <section aria-labelledby="issue-triage-title">
          <h4 id="issue-triage-title" className="section-title">
            Triage
          </h4>
          <TriageForm
            target={target}
            issue={issue.path}
            status={issue.status}
            statuses={statuses}
            canEdit={canRun}
          />
        </section>
      </div>
      <aside className="issue-chat">
        <Chat
          api={{ base: `/api/targets/${encodeURIComponent(target)}/chat`, params: { issue: issue.path } }}
          label={issue.path.split("/").pop()!}
          signal={chatSignal}
          canApply={canRun}
          skillsFor={target}
        />
      </aside>
      <div className="issue-body">
        <section aria-labelledby="issue-runs-title">
          <h4 id="issue-runs-title" className="section-title">
            Runs of this issue
          </h4>
          <RunHistory
            target={target}
            issue={issue.path}
            plan={plan}
            signal={runSignal}
            from={{ ...back, issue: issue.path }}
            go={go}
          />
        </section>
        <div className="prose">
          <Markdown remarkPlugins={[remarkGfm]}>
            {withoutTitle(markdown)}
          </Markdown>
        </div>
      </div>
    </article>
  );
}

/** The header already shows the title; drop the file's first `# ` line so it isn't repeated. */
function withoutTitle(md: string): string {
  return md.replace(/^# .*\n+/, "");
}
