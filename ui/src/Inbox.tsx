import { useEffect, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { fmtNumber, load, post, statusLabel, type InboxItem, type Load } from "./api.ts";
import { Lamp } from "./Lamp.tsx";
import { Problem } from "./Problem.tsx";
import { linkTo, type Place } from "./nav.ts";

/** Escalated issues: the question that stopped the agent, and a form to answer it. */
export function Inbox({
  target,
  version,
  canAnswer,
  go,
}: {
  target: string;
  /** Changes when the backlog changed on disk. */
  version: number;
  canAnswer: boolean;
  go: (p: Place) => void;
}) {
  const [items, setItems] = useState<Load<InboxItem[]>>({ state: "loading" });

  useEffect(() => {
    let live = true;
    load<InboxItem[]>(`/api/targets/${encodeURIComponent(target)}/inbox`).then((r) => live && setItems(r));
    return () => {
      live = false;
    };
  }, [target, version]);

  if (items.state === "loading") return <p className="empty">Reading the inbox…</p>;
  if (items.state === "error") return <Problem title="The inbox can't be read" errors={items.errors} />;
  if (items.data.length === 0) {
    return <p className="empty">No escalations. When the agent or the factory stops on a question, it lands here.</p>;
  }

  return (
    <div className="inbox">
      <p className="queue-intro">
        {items.data.length === 1 ? "One issue is" : `${items.data.length} issues are`} waiting on an answer.
      </p>
      <ul className="inbox-list">
        {items.data.map((item) => (
          <InboxEntry key={item.issue.path} target={target} item={item} canAnswer={canAnswer} go={go} />
        ))}
      </ul>
    </div>
  );
}

function InboxEntry({ target, item, canAnswer, go }: { target: string; item: InboxItem; canAnswer: boolean; go: (p: Place) => void }) {
  const { issue, question, run } = item;
  const [answer, setAnswer] = useState("");
  const [requeue, setRequeue] = useState(true);
  const [state, setState] = useState<{ busy?: boolean; error?: string; commit?: string }>({});
  const formId = `answer-${issue.path.replace(/[^a-z0-9]/gi, "-")}`;

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    setState({ busy: true });
    const r = await post<{ commit: string }>(`/api/targets/${encodeURIComponent(target)}/answer`, { issue: issue.path, answer, requeue });
    if (r.state === "ready") setState({ commit: r.data.commit });
    else setState({ error: r.state === "error" ? r.errors[0] : "Answering failed." });
  };

  return (
    <li className="inbox-item">
      <header className="inbox-head">
        <Lamp tone={issue.tone} />
        <span className="issue-number">{fmtNumber(issue)}</span>
        <a className="quiet-link inbox-title" {...linkTo({ target, view: "inbox", issue: issue.path }, go)}>
          {issue.title}
        </a>
        <span className="queue-status">
          {statusLabel(issue.status)}, {issue.feature}
        </span>
      </header>
      <div className="prose inbox-question">
        {question ? <Markdown remarkPlugins={[remarkGfm]}>{question}</Markdown> : <p className="hint">No comment explains it; open the issue.</p>}
      </div>
      {run && (
        <p className="hint">
          From{" "}
          <a {...linkTo({ target, view: "inbox", issue: null, run: run.id }, go)}>
            the run of {new Date(run.startedAt).toLocaleString()}
          </a>
          .
        </p>
      )}
      {state.commit ? (
        <p className="allowed" role="status">
          Answered in {state.commit}
          {requeue ? "; back in the agent's queue." : "."}
        </p>
      ) : (
        <form className="answer-form" onSubmit={send} aria-label={`Answer to ${issue.title}`}>
          <label id={`${formId}-label`} htmlFor={formId}>
            Your answer
          </label>
          <textarea id={formId} value={answer} onChange={(e) => setAnswer(e.target.value)} rows={3} />
          <label className="check">
            <input type="checkbox" checked={requeue} onChange={(e) => setRequeue(e.target.checked)} />
            Send it back to the agent (set to ready for agent)
          </label>
          <span className="answer-actions">
            <button type="submit" disabled={!answer.trim() || state.busy || !canAnswer}>
              {state.busy ? "Answering…" : "Answer"}
            </button>
            {!canAnswer && <span className="hint">A run is active on this target; answer when it is over.</span>}
            {state.error && (
              <span className="run-error" role="alert">
                {state.error}
              </span>
            )}
          </span>
        </form>
      )}
    </li>
  );
}
