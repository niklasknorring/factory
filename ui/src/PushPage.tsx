import { useEffect, useState } from "react";
import { load, post, type Load, type PushView } from "./api.ts";
import { Lamp } from "./Lamp.tsx";
import { PushWhenDone } from "./PushWhenDone.tsx";
import { Problem } from "./Problem.tsx";
import type { PushResult } from "../../src/driver/push.ts";

/**
 * Push the target's branch to its remote: what would go, what the remote has that we don't, and
 * anything uncommitted. Pushing may deploy, so it takes two clicks.
 */
export function PushPage({ target, signal, canPush }: { target: string; signal: number; canPush: boolean }) {
  const [view, setView] = useState<Load<PushView>>({ state: "loading" });
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<PushResult | null>(null);
  // While a push runs, the previous result would read as this one's.
  const [inFlight, setInFlight] = useState(false);
  const base = `/api/targets/${encodeURIComponent(target)}/push`;

  const refresh = async (fetch: boolean) => {
    if (fetch) setChecking(true);
    const v = await load<PushView>(fetch ? `${base}?fetch=1` : base);
    setView((old) => (v.state === "error" && old.state === "ready" ? old : v));
    if (fetch) setChecking(false);
  };

  // Ask the remote when the page opens; afterwards local changes refresh from disk.
  useEffect(() => {
    setView({ state: "loading" });
    setResult(null);
    void refresh(true);
  }, [base]);
  useEffect(() => {
    void refresh(false);
  }, [signal]);

  if (view.state === "loading") return <p className="empty">Asking the remote…</p>;
  if (view.state === "error") return <Problem title="Pushing isn't available" errors={view.errors} />;
  const v = view.data;
  const shown = inFlight || v.pushing ? null : (result ?? v.last);

  return (
    <section className="push" aria-labelledby="push-title">
      <h3 id="push-title" className="issue-title">
        Push to {v.upstream}
      </h3>
      <p className="push-summary">
        <Lamp tone={v.ahead.length && v.onBranch && !v.dirty.length ? "ready" : "idle"} /> {summary(v)}
        <button type="button" className="quiet-button" disabled={checking || v.pushing} onClick={() => refresh(true)}>
          {checking ? "Checking…" : "Check the remote again"}
        </button>
      </p>
      <PushWhenDone target={target} />
      {v.fetchError && (
        <p className="run-error">
          The remote couldn't be reached, so this is as of the last check: {v.fetchError}
        </p>
      )}

      {v.prUrl && (
        <p className="push-pr">
          <a href={v.prUrl} target="_blank" rel="noreferrer">
            Open a pull request from {v.branch} into {v.base}
          </a>
        </p>
      )}

      {v.ahead.length > 0 && <Commits title={v.newBranch ? `Your commits (${v.branch} is new on ${v.remote})` : "Your commits"} list={v.ahead} />}
      {v.behind.length > 0 && <Commits title={`New on ${v.upstream}`} list={v.behind} note="Your commits go on top of these before pushing." />}
      {v.dirty.length > 0 && <Uncommitted target={target} files={v.dirty} canCommit={canPush && !v.pushing} onDone={() => refresh(false)} />}

      {v.ahead.length > 0 && (
        <PushButton
          base={base}
          head={v.head}
          count={v.ahead.length}
          upstream={v.upstream}
          gate={v.gate}
          disabled={!canPush || v.pushing || !v.onBranch || v.dirty.length > 0 || !v.head}
          onStart={() => setInFlight(true)}
          onDone={(r) => {
            setInFlight(false);
            if (r) setResult(r);
            void refresh(false);
          }}
        />
      )}
      {!canPush && <p className="hint">A run is active on this target; push when it is over.</p>}
      {v.pushing && <p className="hint">A push is in progress.</p>}

      {shown && <Steps result={shown} />}
    </section>
  );
}

function summary(v: PushView): string {
  if (!v.onBranch) return `The target isn't on ${v.branch} or a work branch, so nothing can be pushed from here.`;
  const n = v.ahead.length;
  const commits = `${n} ${n === 1 ? "commit" : "commits"}`;
  if (v.dirty.length) return `${commits} to push, and ${v.dirty.length} uncommitted ${v.dirty.length === 1 ? "file" : "files"} to commit or discard first.`;
  if (!n && v.behind.length) return `Nothing to push. ${v.upstream} has ${v.behind.length} new ${v.behind.length === 1 ? "commit" : "commits"}; the next push takes them in.`;
  if (!n) return `Up to date with ${v.upstream}.`;
  return `${commits} to push.`;
}

function Commits({ title, list, note }: { title: string; list: string[]; note?: string }) {
  return (
    <section className="push-list">
      <h4 className="section-title">{title}</h4>
      {note && <p className="hint">{note}</p>}
      <ul>
        {list.map((c) => {
          const [sha, ...rest] = c.split(" ");
          return (
            <li key={c}>
              <span className="history-commit">{sha}</span> {rest.join(" ")}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Uncommitted({ target, files, canCommit, onDone }: { target: string; files: string[]; canCommit: boolean; onDone: () => void }) {
  const [chosen, setChosen] = useState<string[]>(files);
  const [message, setMessage] = useState("");
  const [state, setState] = useState<{ busy?: boolean; error?: string }>({});
  useEffect(() => setChosen((c) => c.filter((f) => files.includes(f))), [files.join("\0")]);

  const commit = async (e: React.FormEvent) => {
    e.preventDefault();
    setState({ busy: true });
    const r = await post(`/api/targets/${encodeURIComponent(target)}/push/commit`, { files: chosen, message });
    if (r.state === "ready") {
      setMessage("");
      setState({});
      onDone();
    } else setState({ error: r.state === "error" ? r.errors[0] : "Committing failed." });
  };

  return (
    <section className="push-list">
      <h4 className="section-title">Uncommitted</h4>
      <form className="answer-form" onSubmit={commit} aria-label="Commit uncommitted files">
        <ul className="push-files">
          {files.map((f) => (
            <li key={f}>
              <label className="check">
                <input
                  type="checkbox"
                  checked={chosen.includes(f)}
                  onChange={(e) => setChosen((c) => (e.target.checked ? [...c, f] : c.filter((x) => x !== f)))}
                />
                <span className="issue-path">{f}</span>
              </label>
            </li>
          ))}
        </ul>
        <label htmlFor="push-message">Commit message</label>
        <input id="push-message" className="push-message" value={message} onChange={(e) => setMessage(e.target.value)} />
        <span className="answer-actions">
          <button type="submit" disabled={!canCommit || !chosen.length || !message.trim() || state.busy}>
            {state.busy ? "Committing…" : `Commit ${chosen.length} ${chosen.length === 1 ? "file" : "files"}`}
          </button>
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

/** Two clicks: the first arms it for a few seconds, the second pushes. */
function PushButton({
  base,
  head,
  count,
  upstream,
  gate,
  disabled,
  onStart,
  onDone,
}: {
  base: string;
  head: string | null;
  count: number;
  upstream: string;
  gate: string | null;
  disabled: boolean;
  onStart: () => void;
  /** With the push's result, or null when it was refused before it started. */
  onDone: (r: PushResult | null) => void;
}) {
  const [state, setState] = useState<"idle" | "armed" | "pushing" | { error: string }>("idle");

  useEffect(() => {
    if (state !== "armed") return;
    const t = setTimeout(() => setState("idle"), 5000);
    return () => clearTimeout(t);
  }, [state]);

  const click = async () => {
    if (state === "idle" || typeof state === "object") return setState("armed");
    if (state !== "armed") return;
    setState("pushing");
    onStart();
    let res: Response;
    try {
      res = await fetch(base, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ head }) });
    } catch {
      onDone(null);
      return setState({ error: "The factory server is not reachable." });
    }
    const body = (await res.json().catch(() => null)) as (PushResult & { errors?: string[] }) | null;
    if (body?.steps) {
      setState("idle");
      onDone(body);
    } else {
      onDone(null);
      setState({ error: body?.errors?.join(" ") ?? `Pushing failed (${res.status}).` });
    }
  };

  const commits = `${count} ${count === 1 ? "commit" : "commits"}`;
  return (
    <span className="push-button">
      <button type="button" onClick={click} disabled={disabled || state === "pushing"} data-armed={state === "armed" || undefined}>
        {state === "armed" ? `Click again to push to ${upstream}` : state === "pushing" ? "Pushing…" : `Push ${commits}`}
      </button>
      {state === "armed" && <span className="hint">{gate ? `Runs ${gate} first. ` : ""}Pushing may deploy.</span>}
      {state === "pushing" && <span className="hint">{gate ? `Fetching, then ${gate}, then pushing.` : "Fetching, then pushing."}</span>}
      {typeof state === "object" && (
        <span className="run-error" role="alert">
          {state.error}
        </span>
      )}
    </span>
  );
}

const STEP = { fetch: "Fetch", rebase: "Rebase onto the remote", gate: "Gate", push: "Push" } as const;

function Steps({ result }: { result: PushResult }) {
  return (
    <section className="push-list" aria-live="polite">
      <h4 className="section-title">{result.ok ? "Last push" : "Last push stopped"}</h4>
      <ol className="push-steps">
        {result.steps.map((s, i) => {
          const [first, ...rest] = s.detail.split("\n");
          return (
            <li key={i}>
              <p className="push-step">
                <Lamp tone={s.ok ? "ready" : "stop"} /> <strong>{STEP[s.name]}</strong> {first}
              </p>
              {rest.join("\n").trim() && <pre className="push-output">{rest.join("\n").trim()}</pre>}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
