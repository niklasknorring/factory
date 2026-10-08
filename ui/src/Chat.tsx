import { useEffect, useRef, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  load,
  post,
  type ChatMessageView,
  type ChatView,
  type CreatedView,
  type Load,
} from "./api.ts";
import { foldDiff, type DiffLine } from "../../src/core/line-diff.ts";
import { Lamp } from "./Lamp.tsx";
import { Problem } from "./Problem.tsx";

/** Where a chat lives on the server: the route, and what identifies it (`{ issue }` or `{ draft }`). */
export type ChatApi = { base: string; params: Record<string, string> };

/** What an intake proposal's Apply did, for the page to follow up (open the run). */
export type Applied = CreatedView;

/**
 * A chat with an agent that reads the target's code and docs: the triage chat on an issue, or an
 * intake draft. It changes nothing itself; its proposals reach the backlog only through Apply.
 * An intake chat without a draft yet starts one with its first message (`onStarted`).
 */
export function Chat({
  api,
  signal,
  canApply,
  title = "Talk it through",
  intro = "Ask about this issue, or say what you've decided. The agent reads the code and the docs. It changes nothing until you apply one of its proposals.",
  placeholder = "Ask or decide something about this issue",
  label,
  features,
  onStarted,
  onApplied,
}: {
  api: ChatApi;
  signal: number;
  canApply: boolean;
  title?: string;
  intro?: string;
  placeholder?: string;
  /** What the proposal's diff is of (the issue's file name). */
  label?: string;
  /** Intake: existing feature folders, offered when choosing where new issues go. */
  features?: string[];
  onStarted?: (draft: string) => void;
  onApplied?: (r: Applied) => void;
}) {
  const [view, setView] = useState<Load<ChatView>>({ state: "loading" });
  // Bumped by our own actions, so the page doesn't depend on the live stream alone.
  const [tick, setTick] = useState(0);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState<{ busy?: boolean; error?: string }>(
    {},
  );
  const log = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const { base, params } = api;
  const query = new URLSearchParams(params).toString();
  // A chat that doesn't exist yet: nothing to load until the first message starts it.
  const unstarted = query === "";

  useEffect(() => {
    setView(unstarted ? { state: "ready", data: { messages: [], live: null } } : { state: "loading" });
    setDraft("");
    setSending({});
  }, [base, query]);

  useEffect(() => {
    if (unstarted) return;
    let live = true;
    load<ChatView>(`${base}?${query}`).then(
      (v) =>
        // A failed background refresh keeps the transcript on screen.
        live &&
        setView((old) =>
          v.state === "error" && old.state === "ready" ? old : v,
        ),
    );
    return () => {
      live = false;
    };
  }, [base, query, signal, tick]);

  // Follow the conversation, unless the owner has scrolled up to read.
  useEffect(() => {
    const el = log.current;
    if (el && atBottom.current) el.scrollTop = el.scrollHeight;
  }, [view]);

  const answering = view.state === "ready" && view.data.live !== null;
  const refresh = () => setTick((n) => n + 1);

  // While the agent answers, check every few seconds too, in case the live stream is down.
  useEffect(() => {
    if (!answering) return;
    const t = setInterval(() => setTick((n) => n + 1), 3000);
    return () => clearInterval(t);
  }, [answering]);

  const send = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!draft.trim() || answering || sending.busy) return;
    setSending({ busy: true });
    atBottom.current = true;
    const r = await post<{ draft?: string }>(base, { ...params, text: draft });
    if (r.state === "ready") {
      setDraft("");
      setSending({});
      setTick((n) => n + 1);
      if (unstarted && r.data.draft) onStarted?.(r.data.draft);
    } else
      setSending({
        error: r.state === "error" ? r.errors[0] : "Sending failed.",
      });
  };

  return (
    <section className="chat" aria-labelledby="chat-title">
      <h4 id="chat-title" className="section-title">
        {title}
      </h4>
      <div
        className="chat-log"
        ref={log}
        onScroll={(e) => {
          const el = e.currentTarget;
          atBottom.current =
            el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
        aria-live="polite"
      >
        {view.state === "loading" && <p className="empty">Opening the chat…</p>}
        {view.state === "error" && (
          <Problem title="The chat can't be opened" errors={view.errors} />
        )}
        {view.state === "ready" &&
          view.data.messages.length === 0 &&
          !answering && (
            <p className="chat-empty">{intro}</p>
          )}
        {view.state === "ready" &&
          view.data.messages.map((m) => (
            <Message
              key={m.id}
              m={m}
              api={api}
              label={label}
              features={features}
              canApply={canApply && !answering}
              onChange={refresh}
              onApplied={onApplied}
            />
          ))}
        {view.state === "ready" && view.data.live && (
          <Answering api={api} live={view.data.live} onChange={refresh} />
        )}
      </div>
      <form
        className="chat-compose"
        onSubmit={send}
        aria-label="Message the agent"
      >
        <label htmlFor="chat-draft" className="visually-hidden">
          Message to the agent
        </label>
        <textarea
          id="chat-draft"
          value={draft}
          rows={3}
          placeholder={placeholder}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void send();
          }}
        />
        <span className="answer-actions">
          <button
            type="submit"
            disabled={!draft.trim() || answering || sending.busy}
          >
            {sending.busy ? "Sending…" : "Send"}
          </button>
          <span className="hint">
            {answering ? "The agent is answering." : "⌘ Enter sends."}
          </span>
          {sending.error && (
            <span className="run-error" role="alert">
              {sending.error}
            </span>
          )}
        </span>
      </form>
    </section>
  );
}

type MessageProps = {
  m: ChatMessageView;
  api: ChatApi;
  label: string | undefined;
  features: string[] | undefined;
  canApply: boolean;
  onChange: () => void;
  onApplied: ((r: Applied) => void) | undefined;
};

function Message(props: MessageProps) {
  const { m } = props;
  const time = new Date(m.at).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
  return (
    <article
      className={`chat-msg chat-${m.role}`}
      aria-label={m.role === "owner" ? `You, ${time}` : `Agent, ${time}`}
    >
      <p className="chat-who">
        {m.role === "owner" ? "You" : "Agent"}{" "}
        <span className="chat-when">{time}</span>
        {m.costUsd !== null && (
          <span className="chat-when">${m.costUsd.toFixed(2)}</span>
        )}
      </p>
      {m.role === "owner" ? (
        <p className="chat-owner-text">{m.text}</p>
      ) : (
        m.prose && (
          <div className="prose chat-prose">
            <Markdown remarkPlugins={[remarkGfm]}>{m.prose}</Markdown>
          </div>
        )
      )}
      {m.error && <p className="run-error">{m.error}</p>}
      {m.warning && <p className="run-error">{m.warning}</p>}
      {m.proposal && (
        <ProposalBox {...props} />
      )}
    </article>
  );
}

function ProposalBox({ m, api, label, features, canApply, onChange, onApplied }: MessageProps) {
  const [state, setState] = useState<{ busy?: "apply" | "run"; error?: string }>({});
  const p = m.proposal!;
  const intake = p.state === "ready" && p.feature !== undefined;
  const [folder, setFolder] = useState(p.state === "ready" ? (p.feature ?? "") : "");

  const apply = async (run: boolean) => {
    setState({ busy: run ? "run" : "apply" });
    const r = await post<Applied>(`${api.base}/apply`, {
      ...api.params,
      message: m.id,
      ...(intake ? { feature: folder.trim(), run } : {}),
    });
    setState(r.state === "error" ? { error: r.errors[0] } : {});
    if (r.state === "ready") onApplied?.(r.data);
    onChange();
  };

  const count = p.state === "ready" ? p.newFiles.length : 0;
  const issues = count === 1 ? "the issue" : `${count} issues`;
  const moved = intake && p.state === "ready" && folder.trim() !== p.feature;

  return (
    <div className="proposal" role="group" aria-label="Proposal">
      <p className="proposal-head">
        {p.state === "applied" ? (
          <>
            <Lamp tone="done" /> Applied in {p.commit}
          </>
        ) : p.state === "blocked" ? (
          <>Proposal, not applicable</>
        ) : (
          <>Proposal</>
        )}
      </p>
      {p.state === "blocked" && (
        <p className="hint">
          {p.reason.charAt(0).toUpperCase() + p.reason.slice(1)}. Reply in the
          chat and the agent can propose again.
        </p>
      )}
      {p.state === "ready" && (
        <>
          {p.diff.length > 0 && <Diff lines={p.diff} label={label ?? "the issue"} />}
          {p.newFiles.map((f) => (
            <details key={f.path} className="proposal-new" open={intake && count === 1}>
              <summary>New issue {moved ? f.path.split("/").pop()!.replace(/^\d+-/, "") : f.path.split("/").pop()}</summary>
              <pre>{f.text}</pre>
            </details>
          ))}
          {intake && (
            <label className="proposal-folder">
              <span>Feature folder</span>
              <input
                value={folder}
                list={`folders-${m.id}`}
                onChange={(e) => setFolder(e.target.value)}
                spellCheck={false}
                autoCapitalize="off"
              />
              <datalist id={`folders-${m.id}`}>
                {features?.map((f) => <option key={f} value={f} />)}
              </datalist>
              <span className="hint">
                {moved
                  ? "Numbers are given in this folder when you apply. Check any “Depends on” lines."
                  : `Goes to ${p.newFiles[0]!.path.replace(/[^/]*$/, "")}`}
              </span>
            </label>
          )}
          <span className="answer-actions">
            <button
              type="button"
              onClick={() => apply(false)}
              disabled={!canApply || !!state.busy || (intake && !folder.trim())}
            >
              {state.busy === "apply"
                ? "Applying…"
                : intake
                  ? `Create ${issues}`
                  : count
                    ? `Apply and create ${issues}`
                    : "Apply"}
            </button>
            {intake && p.runnable && (
              <button
                type="button"
                className="secondary"
                onClick={() => apply(true)}
                disabled={!canApply || !!state.busy || !folder.trim()}
              >
                {state.busy === "run" ? "Starting…" : `Create and run`}
              </button>
            )}
            {!canApply && (
              <span className="hint">Wait until nothing is running.</span>
            )}
            {state.error && (
              <span className="run-error" role="alert">
                {state.error}
              </span>
            )}
          </span>
        </>
      )}
    </div>
  );
}

function Diff({ lines, label }: { lines: DiffLine[]; label: string }) {
  return (
    <div className="diff" role="figure" aria-label={`Changes to ${label}`}>
      {foldDiff(lines, 2).map((h, k) =>
        "folded" in h ? (
          <div key={k} className="diff-fold">
            {h.folded} unchanged {h.folded === 1 ? "line" : "lines"}
          </div>
        ) : (
          h.lines.map((l, j) => (
            <div key={`${k}-${j}`} className={`diff-line diff-${l.op}`}>
              <span
                className="diff-mark"
                aria-label={
                  l.op === "add"
                    ? "added"
                    : l.op === "del"
                      ? "removed"
                      : undefined
                }
              >
                {l.op === "add" ? "+" : l.op === "del" ? "−" : " "}
              </span>
              <span className="diff-text">{l.text || " "}</span>
            </div>
          ))
        ),
      )}
    </div>
  );
}

function Answering({
  api,
  live,
  onChange,
}: {
  api: ChatApi;
  live: NonNullable<ChatView["live"]>;
  onChange: () => void;
}) {
  const [stopping, setStopping] = useState(false);
  const last = live.activity.at(-1);
  return (
    <article
      className="chat-msg chat-agent chat-live"
      aria-label="Agent, answering"
    >
      <p className="chat-who">
        <Lamp tone="running" /> Agent is{" "}
        {last ? `working: ${last}` : "reading"}
      </p>
      {live.text && (
        <div className="prose chat-prose">
          <Markdown remarkPlugins={[remarkGfm]}>{live.text}</Markdown>
        </div>
      )}
      <button
        type="button"
        className="quiet-button"
        disabled={stopping}
        onClick={async () => {
          setStopping(true);
          await post(`${api.base}/stop`, api.params);
          onChange();
        }}
      >
        {stopping ? "Stopping…" : "Stop answering"}
      </button>
    </article>
  );
}
