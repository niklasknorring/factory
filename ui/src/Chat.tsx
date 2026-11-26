import { useEffect, useRef, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  fmtUsage,
  load,
  post,
  type ChatMessageView,
  type ChatView,
  type CreatedView,
  type Load,
  type SkillView,
  type SkillsView,
} from "./api.ts";
import { foldDiff, type DiffLine } from "../../src/core/line-diff.ts";
import { attachmentLabel, IMAGE_TYPES, imageType, MAX_FILE_BYTES, MAX_IMAGE_BYTES, MAX_IMAGES } from "../../src/core/chat-images.ts";
import { Lamp } from "./Lamp.tsx";
import { Problem } from "./Problem.tsx";

/** Where a chat lives on the server: the route, and what identifies it (`{ issue }` or `{ draft }`). */
export type ChatApi = { base: string; params: Record<string, string> };

/** What an intake proposal's Apply did, for the page to follow up (open the run). */
export type Applied = CreatedView;

/**
 * A chat with an agent that reads the target's code and docs: an issue, intake draft or project.
 * Its proposals reach the backlog only through Apply.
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
  target,
  peerFeatures,
  onStarted,
  onApplied,
  loadWithoutParams = false,
  skillsFor,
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
  /** Intake: this chat's target, and the feature folders of the targets grouped with it. */
  target?: string;
  peerFeatures?: Record<string, string[]>;
  onStarted?: (draft: string) => void;
  onApplied?: (r: Applied) => void;
  /** Project chats have no identifying query parameters but already have a transcript. */
  loadWithoutParams?: boolean;
  /** The target whose skills the owner can pick from for a message. Without it there is no picker. */
  skillsFor?: string;
}) {
  const [view, setView] = useState<Load<ChatView>>({ state: "loading" });
  // Bumped by our own actions, so the page doesn't depend on the live stream alone.
  const [tick, setTick] = useState(0);
  const [draft, setDraft] = useState("");
  // Pasted or dropped screenshots and files, as data URLs, until the message is sent.
  const [images, setImages] = useState<{ url: string; name: string; picture: boolean }[]>([]);
  const [imageError, setImageError] = useState<string | null>(null);
  const [sending, setSending] = useState<{ busy?: boolean; error?: string }>(
    {},
  );
  // The skill for the next message only; it is shown in the transcript as "/folder text".
  const [skills, setSkills] = useState<SkillView[]>([]);
  const [skill, setSkill] = useState("");
  const log = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const { base, params } = api;
  const query = new URLSearchParams(params).toString();
  // A chat that doesn't exist yet: nothing to load until the first message starts it.
  const unstarted = query === "" && !loadWithoutParams;

  useEffect(() => {
    setView(unstarted ? { state: "ready", data: { messages: [], live: null } } : { state: "loading" });
    setDraft("");
    setImages([]);
    setImageError(null);
    setSending({});
  }, [base, query]);

  useEffect(() => {
    setSkill("");
    if (!skillsFor) return;
    let live = true;
    load<SkillsView>(`/api/targets/${encodeURIComponent(skillsFor)}/skills`).then((v) => {
      if (live) setSkills(v.state === "ready" ? v.data.skills.filter((s) => s.origin !== "loop") : []);
    });
    return () => {
      live = false;
    };
  }, [skillsFor, signal]);

  useEffect(() => {
    if (unstarted) return;
    let live = true;
    load<ChatView>(query ? `${base}?${query}` : base).then(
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
  }, [base, query, signal, tick, unstarted]);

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

  const attach = async (files: File[]) => {
    if (!files.length) return false;
    const problems: string[] = [];
    const added: { url: string; name: string; picture: boolean }[] = [];
    for (const f of files) {
      const label = f.name || "That file";
      const picture = !!IMAGE_TYPES[f.type];
      if (picture && f.size > MAX_IMAGE_BYTES) problems.push(`${label} is over ${MAX_IMAGE_BYTES / 1024 / 1024} MB; crop or shrink it.`);
      else if (f.size > MAX_FILE_BYTES) problems.push(`${label} is over ${MAX_FILE_BYTES / 1024 / 1024} MB.`);
      else if (f.size === 0) problems.push(`${label} is empty.`);
      else added.push({ url: await dataUrl(f), name: f.name || "pasted image", picture });
    }
    if (images.length + added.length > MAX_IMAGES) problems.push(`Attach at most ${MAX_IMAGES} files to one message.`);
    setImages((old) => [...old, ...added].slice(0, MAX_IMAGES));
    setImageError(problems[0] ?? null);
    return true;
  };

  const canSend = (!!draft.trim() || images.length > 0) && !answering && !sending.busy;

  const send = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!canSend) return;
    setSending({ busy: true });
    atBottom.current = true;
    const r = await post<{ draft?: string }>(base, { ...params, text: draft, ...(images.length ? { images: images.map((i) => i.url) } : {}), ...(skill ? { skill } : {}) });
    if (r.state === "ready") {
      setDraft("");
      setSkill("");
      setImages([]);
      setImageError(null);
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
              target={target}
              peerFeatures={peerFeatures}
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
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes("Files")) e.preventDefault();
        }}
        onDrop={(e) => {
          const files = [...e.dataTransfer.files];
          if (files.length) {
            e.preventDefault();
            void attach(files);
          }
        }}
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
          onPaste={(e) => {
            const files = [...e.clipboardData.files];
            // Text pastes as usual; only a file or image is taken over.
            if (files.length) {
              e.preventDefault();
              void attach(files);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void send();
          }}
        />
        {skills.length > 0 && (
          <div className="chat-skill">
            <label htmlFor="chat-skill">Use a skill</label>
            <select id="chat-skill" value={skill} onChange={(e) => setSkill(e.target.value)}>
              <option value="">None</option>
              {(["added", "bundled"] as const).map((origin) => {
                const group = skills.filter((s) => s.origin === origin);
                return group.length === 0 ? null : (
                  <optgroup key={origin} label={origin === "added" ? "Added to this project" : "Built in"}>
                    {group.map((s) => (
                      <option key={s.dir} value={s.dir}>
                        {s.name === s.dir ? s.dir : `${s.dir} (${s.name})`}
                      </option>
                    ))}
                  </optgroup>
                );
              })}
            </select>
            <span className="hint">
              {skills.find((s) => s.dir === skill)?.description || "The agent reads the skill first and follows it for this message."}
            </span>
          </div>
        )}
        {images.length > 0 && (
          <ul className="chat-attachments" aria-label="Attachments to send">
            {images.map((a, n) => (
              <li key={n}>
                {a.picture ? <img src={a.url} alt={`Pasted image ${n + 1}`} /> : <span className="chat-file">{a.name}</span>}
                <button
                  type="button"
                  className="quiet-button"
                  onClick={() => setImages((old) => old.filter((_, k) => k !== n))}
                >
                  Remove<span className="visually-hidden"> {a.picture ? `image ${n + 1}` : a.name}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {imageError && (
          <span className="run-error" role="alert">
            {imageError}
          </span>
        )}
        <span className="answer-actions">
          <button type="submit" disabled={!canSend}>
            {sending.busy ? "Sending…" : "Send"}
          </button>
          <span className="hint">
            {answering ? "The agent is answering." : "⌘ Enter sends. Paste or drop a screenshot or any file to attach it."}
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
  target: string | undefined;
  peerFeatures: Record<string, string[]> | undefined;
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
        {m.usage !== null && <span className="chat-when">{fmtUsage(m.usage)}</span>}
      </p>
      {m.role === "owner" ? (
        <>
          {m.text && <p className="chat-owner-text">{m.text}</p>}
          {m.images.length > 0 && (
            <ul className="chat-attachments">
              {m.images.map((name, n) => (
                <li key={name}>
                  <a href={`/api/chat-images/${name}`} target="_blank" rel="noreferrer">
                    {imageType(name) ? (
                      <img src={`/api/chat-images/${name}`} alt={`Screenshot ${n + 1}, opens full size`} />
                    ) : (
                      <span className="chat-file">{attachmentLabel(name)}</span>
                    )}
                  </a>
                </li>
              ))}
            </ul>
          )}
        </>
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

function ProposalBox({ m, api, label, features, target, peerFeatures, canApply, onChange, onApplied }: MessageProps) {
  const [state, setState] = useState<{ busy?: "apply" | "run"; error?: string }>({});
  const p = m.proposal!;
  const intake = p.state === "ready" && p.feature !== undefined;
  // One section per target the proposal files in: this chat's own (when it has issues) and the others.
  const parts: Part[] =
    p.state === "ready" && intake
      ? [
          ...(p.newFiles.length ? [{ target: target ?? "", feature: p.feature!, newFiles: p.newFiles, own: true }] : []),
          ...(p.others ?? []).map((o) => ({ ...o, own: false })),
        ]
      : [];
  const [folders, setFolders] = useState<Record<string, string>>(() => Object.fromEntries(parts.map((x) => [x.target, x.feature])));
  const folderOf = (x: Part) => (folders[x.target] ?? x.feature).trim();

  const apply = async (run: boolean) => {
    setState({ busy: run ? "run" : "apply" });
    const others = Object.fromEntries(parts.filter((x) => !x.own).map((x) => [x.target, folderOf(x)]));
    const own = parts.find((x) => x.own);
    const r = await post<Applied>(`${api.base}/apply`, {
      ...api.params,
      message: m.id,
      ...(intake ? { ...(own ? { feature: folderOf(own) } : {}), ...(Object.keys(others).length ? { folders: others } : {}), run } : {}),
    });
    setState(r.state === "error" ? { error: r.errors[0] } : {});
    if (r.state === "ready") onApplied?.(r.data);
    onChange();
  };

  const count = p.state === "ready" ? (intake ? parts.reduce((n, x) => n + x.newFiles.length, 0) : p.newFiles.length) : 0;
  const issues = count === 1 ? "the issue" : `${count} issues`;
  const multi = parts.length > 1;
  const folderMissing = parts.some((x) => !folderOf(x));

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
          {!intake &&
            p.newFiles.map((f) => (
              <details key={f.path} className="proposal-new">
                <summary>New issue {f.path.split("/").pop()}</summary>
                <pre>{f.text}</pre>
              </details>
            ))}
          {parts.map((x) => {
            const moved = folderOf(x) !== x.feature;
            return (
              <section key={x.target} className="proposal-part" aria-label={multi ? `Issues for ${x.target}` : undefined}>
                {multi && <h5 className="proposal-target">{x.target}{x.own ? "" : " (grouped target)"}</h5>}
                {x.newFiles.map((f) => (
                  <details key={f.path} className="proposal-new" open={!multi && count === 1}>
                    <summary>New issue {moved ? f.path.split("/").pop()!.replace(/^\d+-/, "") : f.path.split("/").pop()}</summary>
                    <pre>{f.text}</pre>
                  </details>
                ))}
                <label className="proposal-folder">
                  <span>Feature folder</span>
                  <input
                    value={folders[x.target] ?? x.feature}
                    list={`folders-${m.id}-${x.target}`}
                    onChange={(e) => setFolders({ ...folders, [x.target]: e.target.value })}
                    spellCheck={false}
                    autoCapitalize="off"
                  />
                  <datalist id={`folders-${m.id}-${x.target}`}>
                    {(x.own ? features : peerFeatures?.[x.target])?.map((f) => <option key={f} value={f} />)}
                  </datalist>
                  <span className="hint">
                    {moved
                      ? "Numbers are given in this folder when you apply. Check any “Depends on” lines."
                      : `Goes to ${x.newFiles[0]!.path.replace(/[^/]*$/, "")}`}
                  </span>
                </label>
              </section>
            );
          })}
          <span className="answer-actions">
            <button type="button" onClick={() => apply(false)} disabled={!canApply || !!state.busy || (intake && folderMissing)}>
              {state.busy === "apply"
                ? "Applying…"
                : intake
                  ? multi
                    ? `Create ${issues} in ${parts.length} targets`
                    : `Create ${issues}`
                  : count
                    ? `Apply and create ${issues}`
                    : "Apply"}
            </button>
            {intake && p.runnable && (
              <button type="button" className="secondary" onClick={() => apply(true)} disabled={!canApply || !!state.busy || folderMissing}>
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

type Part = { target: string; feature: string; newFiles: { path: string; text: string }[]; own: boolean };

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
  const [stopError, setStopError] = useState<string | null>(null);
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
          setStopError(null);
          const result = await post(`${api.base}/stop`, api.params);
          if (result.state !== "ready") {
            setStopError(result.state === "error" ? result.errors[0] ?? "Could not stop the agent." : "Could not stop the agent.");
            setStopping(false);
          }
          onChange();
        }}
      >
        {stopping ? "Stopping…" : "Stop answering"}
      </button>
      {stopError && <p className="run-error" role="alert">{stopError}</p>}
    </article>
  );
}

function dataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    // The file's own name rides in the URL, so the agent finds "report.xlsx", not a bare id.
    reader.onload = () => resolve((reader.result as string).replace(";base64,", `;name=${encodeURIComponent(file.name)};base64,`));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}
