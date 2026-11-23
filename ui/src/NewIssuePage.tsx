import { useEffect, useState } from "react";
import { load, post, statusLabel, type CreatedView, type IntakeInfo, type Load } from "./api.ts";
import { Chat, type Applied } from "./Chat.tsx";
import { Problem } from "./Problem.tsx";
import { linkTo, type Place } from "./nav.ts";

/**
 * New backlog issues: an intake chat (describe a problem or paste an error; the agent finds the
 * cause and proposes issues) and a form for an issue you can already write. Each chat is a draft
 * that keeps its session until it is applied or discarded.
 */
export function NewIssuePage({
  target,
  place,
  go,
  signal,
  version,
  canRun,
}: {
  target: string;
  place: Place;
  go: (p: Place, mode?: "push" | "replace") => void;
  /** Changes when any of this target's intake drafts changed. */
  signal: number;
  /** Changes when the backlog changed on disk. */
  version: number;
  canRun: boolean;
}) {
  const [info, setInfo] = useState<Load<IntakeInfo>>({ state: "loading" });
  const [created, setCreated] = useState<CreatedView | null>(null);
  const base = `/api/targets/${encodeURIComponent(target)}`;
  const draft = place.draft ?? null;
  const at = (d: string | null): Place => ({ target, view: "new", issue: null, draft: d });

  useEffect(() => {
    let live = true;
    load<IntakeInfo>(`${base}/intake/info`).then((i) => live && setInfo((old) => (i.state === "error" && old.state === "ready" ? old : i)));
    return () => {
      live = false;
    };
  }, [base, signal, version]);

  useEffect(() => setCreated(null), [draft]);

  const afterCreate = (r: Applied) => {
    if (r.run) go({ target: r.run.target ?? target, view: "board", issue: null, run: r.run.id });
    else setCreated(r);
  };

  const discard = async (id: string) => {
    const r = await post(`${base}/intake/discard`, { draft: id });
    if (r.state === "ready" && id === draft) go(at(null), "replace");
    load<IntakeInfo>(`${base}/intake/info`).then((i) => i.state === "ready" && setInfo(i));
  };

  if (info.state === "error") return <Problem title="New issues can't be written here" errors={info.errors} />;
  const data = info.state === "ready" ? info.data : null;
  const open = data?.drafts.filter((d) => !d.appliedCommit || d.id === draft) ?? [];

  return (
    <article className="issue issue-page new-issue" aria-labelledby="new-title">
      <div className="issue-head">
        <header className="issue-header">
          <h3 id="new-title" className="issue-title">
            New issue
          </h3>
          <p className="new-intro">
            Describe a problem or paste an error in the chat. The agent finds the cause in the code and proposes issues for
            you to create. If you already know what to write, use the form instead.
          </p>
          {data && data.peers.length > 0 && (
            <p className="new-intro">
              {target} is grouped with {list(data.peers.map((p) => p.name))}. If the work spans them, the agent can
              propose issues in each, and one click creates them all.
            </p>
          )}
        </header>

        {(open.length > 0 || draft) && (
          <section aria-labelledby="drafts-title">
            <h4 id="drafts-title" className="section-title">
              Drafts
            </h4>
            <ul className="drafts">
              {open.map((d) => (
                <li key={d.id} aria-current={d.id === draft ? "true" : undefined}>
                  <a {...linkTo(at(d.id), go)} className="draft-link">
                    {firstLine(d.firstText)}
                  </a>
                  <span className="chat-when">
                    {d.appliedCommit ? `Created in ${d.appliedCommit}` : when(d.at)}
                  </span>
                  <button type="button" className="quiet-button" onClick={() => discard(d.id)}>
                    {d.appliedCommit ? "Close" : "Discard"}
                  </button>
                </li>
              ))}
            </ul>
            {draft && (
              <a className="quiet-link" {...linkTo(at(null), go)}>
                Start another draft
              </a>
            )}
          </section>
        )}

        {created && <Created created={created} target={target} go={go} />}
      </div>

      <aside className="issue-chat">
        <Chat
          key={draft ?? "new"}
          api={{ base: `${base}/intake`, params: draft ? { draft } : {} }}
          signal={signal}
          canApply={canRun}
          title="Describe the problem"
          intro="Paste an error or a log, or say what should change. The agent reads the code, asks what it needs to know and proposes issues. Nothing is written until you create them."
          placeholder="What's wrong, or what should change?"
          features={data?.features}
          target={target}
          skillsFor={target}
          peerFeatures={data ? Object.fromEntries(data.peers.map((p) => [p.name, p.features])) : undefined}
          onStarted={(d) => go(at(d), "replace")}
          onApplied={afterCreate}
        />
      </aside>

      <div className="issue-body">
        {data && <WriteForm target={target} info={data} canRun={canRun} onCreated={afterCreate} />}
      </div>
    </article>
  );
}

function Created({ created, target, go }: { created: CreatedView; target: string; go: (p: Place) => void }) {
  const parts = created.parts ?? [{ target, commit: created.commit, files: created.files }];
  return (
    <div className="created" role="status">
      {parts.map((part) => (
        <p key={part.target}>
          Created {parts.length > 1 ? `in ${part.target}, ` : ""}in {part.commit}:{" "}
          {part.files.map((f, i) => (
            <span key={f}>
              {i > 0 && ", "}
              <a {...linkTo({ target: part.target, view: "board", issue: f }, go)}>{f.split("/").pop()}</a>
            </span>
          ))}
          .
        </p>
      ))}
      {created.runRefused && (
        <p className="run-error">The run didn't start: {created.runRefused.join("; ")}.</p>
      )}
    </div>
  );
}

/** For an issue you can already write: it goes through the same checks as the chat's proposals. */
function WriteForm({
  target,
  info,
  canRun,
  onCreated,
}: {
  target: string;
  info: IntakeInfo;
  canRun: boolean;
  onCreated: (r: CreatedView) => void;
}) {
  const [feature, setFeature] = useState("");
  const [title, setTitle] = useState("");
  const [status, setStatus] = useState(info.pickable[0] ?? info.statuses[0] ?? "");
  const [body, setBody] = useState(info.template);
  const [state, setState] = useState<{ busy?: "create" | "run"; error?: string }>({});

  const ready = feature.trim() && title.trim() && status && !state.busy && canRun;
  const runnable = info.pickable.includes(status);

  const create = async (run: boolean) => {
    setState({ busy: run ? "run" : "create" });
    const r = await post<CreatedView>(`/api/targets/${encodeURIComponent(target)}/issues`, {
      feature: feature.trim(),
      title: title.trim(),
      status,
      body,
      run,
    });
    if (r.state === "ready") {
      setTitle("");
      setBody(info.template);
      setState({});
      onCreated(r.data);
    } else setState({ error: r.state === "error" ? r.errors[0] : "Creating failed." });
  };

  return (
    <section aria-labelledby="write-title">
      <h4 id="write-title" className="section-title">
        Write it yourself
      </h4>
      <form
        className="answer-form write-form"
        aria-labelledby="write-title"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) void create(false);
        }}
      >
        <span className="write-row">
          <label htmlFor="write-feature">Feature folder</label>
          <input
            id="write-feature"
            value={feature}
            list="write-features"
            placeholder="e.g. ci-failures"
            spellCheck={false}
            autoCapitalize="off"
            onChange={(e) => setFeature(e.target.value)}
          />
          <datalist id="write-features">
            {info.features.map((f) => (
              <option key={f} value={f} />
            ))}
          </datalist>
        </span>
        <span className="write-row">
          <label htmlFor="write-title-input">Title</label>
          <input id="write-title-input" value={title} onChange={(e) => setTitle(e.target.value)} />
        </span>
        <span className="write-row">
          <label htmlFor="write-status">Status</label>
          <select id="write-status" value={status} onChange={(e) => setStatus(e.target.value)}>
            {info.statuses.map((s) => (
              <option key={s} value={s}>
                {statusLabel(s)}
              </option>
            ))}
          </select>
        </span>
        <label htmlFor="write-body">Issue text, below the title and status lines</label>
        <textarea id="write-body" value={body} onChange={(e) => setBody(e.target.value)} rows={10} spellCheck />
        <span className="answer-actions">
          <button type="submit" disabled={!ready}>
            {state.busy === "create" ? "Creating…" : "Create issue"}
          </button>
          {runnable && (
            <button type="button" className="secondary" disabled={!ready} onClick={() => create(true)}>
              {state.busy === "run" ? "Starting…" : "Create and run"}
            </button>
          )}
          {!canRun && <span className="hint">A run is active on this target; add issues when it is over.</span>}
          {state.error && (
            <span className="run-error" role="alert">
              {state.error}
            </span>
          )}
        </span>
      </form>
    </section>
  );
}

function list(names: string[]): string {
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

function firstLine(text: string): string {
  const line = text.trim().split("\n")[0] ?? "";
  return line.length > 80 ? `${line.slice(0, 79)}…` : line || "Screenshot";
}

function when(iso: string): string {
  const d = new Date(iso);
  const today = new Date().toDateString() === d.toDateString();
  return today
    ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString([], { day: "numeric", month: "short" });
}
