import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { appStateLabel, appTone, fmtDuration, load, post, put, type AppLogLine, type AppLogs, type AppPage as AppPageData, type Load } from "./api.ts";
import { Lamp } from "./Lamp.tsx";
import { Problem } from "./Problem.tsx";

const KEEP_LINES = 2000;

/**
 * Run the project's own app (its dev server) from here: start, stop, restart, the link to open it,
 * and what it prints. The state is the server's; this page only asks and shows.
 */
export function AppPage({ target, signal, logSignal }: { target: string; signal: number; logSignal: number }) {
  const base = `/api/targets/${encodeURIComponent(target)}/app`;
  const [page, setPage] = useState<Load<AppPageData>>({ state: "loading" });
  const [busy, setBusy] = useState<"start" | "stop" | "restart" | null>(null);
  const [errors, setErrors] = useState<string[]>([]);

  useEffect(() => {
    let live = true;
    load<AppPageData>(base).then((p) => live && setPage((old) => (p.state === "error" && old.state === "ready" ? old : p)));
    return () => {
      live = false;
    };
  }, [base, signal]);

  const act = async (what: "start" | "stop" | "restart") => {
    setBusy(what);
    setErrors([]);
    const r = await post(`${base}/${what}`, {});
    if (r.state === "error") setErrors(r.errors);
    setBusy(null);
    // The event stream brings the new state; ask once more in case it is slow or down.
    const p = await load<AppPageData>(base);
    if (p.state === "ready") setPage(p);
  };

  if (page.state === "loading") return <p className="empty">Reading the app's state…</p>;
  if (page.state === "error") return <Problem title="The app can't be controlled" errors={page.errors} />;
  const { app, run, configured, suggestion, agentActive } = page.data;
  const live = app.state === "starting" || app.state === "running" || app.state === "stopping";

  return (
    <section className="app-run" aria-labelledby="app-run-title">
      <h3 id="app-run-title" className="issue-title">Run the app</h3>

      {configured && run ? (
        <>
          <div className="app-panel" data-state={app.state}>
            <div className="app-readout">
              <Lamp tone={appTone(app.state)} />
              <span className="app-state" role="status">{appStateLabel(app.state)}</span>
              {app.state === "running" && app.readyAt && <Uptime since={app.readyAt} />}
            </div>
            {app.state === "running" && app.url ? (
              <a className="app-address" href={app.url} target="_blank" rel="noreferrer">
                <span className="app-address-url">{app.url.replace(/^https?:\/\//, "")}</span>
                <span className="app-address-open">Open in a new tab</span>
              </a>
            ) : (
              <p className="app-address app-address-off" aria-live="polite">
                {app.state === "starting" ? "Waiting for the app to open a port…" : "The link appears here once the app is running."}
              </p>
            )}
            {app.ports.length > 1 && (
              <p className="hint">Also listening on {app.ports.filter((p) => p !== app.port).map((p) => `:${p}`).join(", ")}.</p>
            )}
            {app.message && <p className="run-error">{app.message}{app.state === "failed" || app.state === "crashed" ? ". The log below has the last output." : ""}</p>}
            <div className="app-actions">
              {live || busy ? (
                <>
                  <button type="button" className="app-btn" disabled={!!busy || app.state === "stopping"} onClick={() => act("restart")}>
                    {busy === "restart" ? "Restarting…" : "Restart"}
                  </button>
                  <button type="button" className="app-btn app-btn-stop" disabled={!!busy || app.state === "stopping"} onClick={() => act("stop")}>
                    {busy === "stop" || app.state === "stopping" ? "Stopping…" : "Stop"}
                  </button>
                </>
              ) : (
                <button type="button" className="app-btn app-btn-go" disabled={!!busy} onClick={() => act("start")}>
                  {app.state === "crashed" || app.state === "failed" ? "Start again" : "Start"}
                </button>
              )}
            </div>
            {errors.length > 0 && <p className="run-error">{errors.join(" ")}</p>}
          </div>

          {agentActive && (
            <p className="hint">
              An agent is working in this project. Its builds can clash with the running app, for example in Next.js's <code>.next</code> folder. Restart the app if pages break.
            </p>
          )}

          <RunSettings base={base} current={run} />
          <AppLog target={target} base={base} signal={logSignal} />
        </>
      ) : (
        <Unconfigured base={base} suggestion={suggestion} />
      )}
    </section>
  );
}

function Uptime({ since }: { since: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return <span className="app-uptime">for {fmtDuration(now - Date.parse(since))}</span>;
}

/** The command field. With no command yet it offers what the repo's own scripts suggest. */
function CommandForm({ base, initial, label, onSaved }: { base: string; initial: string; label: string; onSaved?: () => void }) {
  const [command, setCommand] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [saved, setSaved] = useState(false);
  useEffect(() => setCommand(initial), [initial]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setErrors([]);
    setSaved(false);
    const r = await put(`${base}/config`, { command });
    setSaving(false);
    if (r.state === "error") return setErrors(r.errors);
    setSaved(true);
    onSaved?.();
  };

  return (
    <form className="app-form" onSubmit={save}>
      <label className="app-field">
        Command
        <input value={command} onChange={(e) => setCommand(e.target.value)} placeholder="npm run dev" spellCheck={false} autoComplete="off" />
      </label>
      <button type="submit" className="app-btn" disabled={saving || command.trim() === "" || command.trim() === initial}>
        {saving ? "Saving…" : label}
      </button>
      {saved && <span className="hint">Saved. It takes effect at the next start.</span>}
      {errors.length > 0 && <p className="run-error">{errors.join(" ")}</p>}
    </form>
  );
}

function Unconfigured({ base, suggestion }: { base: string; suggestion: string | null }) {
  return (
    <div className="app-panel app-panel-empty">
      <p className="app-empty-title">This project has no run command yet.</p>
      <p className="hint">
        {suggestion ? `Its package.json suggests ${suggestion}. ` : "Type the command that starts it, as you would in a terminal inside the project. "}
        Saving writes it to factory.config.json and commits that file on its own.
      </p>
      <CommandForm base={base} initial={suggestion ?? ""} label="Save command" />
    </div>
  );
}

function RunSettings({ base, current }: { base: string; current: NonNullable<AppPageData["run"]> }) {
  return (
    <details className="app-settings">
      <summary>Settings</summary>
      <CommandForm base={base} initial={current.command} label="Save command" />
      <dl className="app-facts">
        <dt>Folder</dt>
        <dd>{current.cwd}</dd>
        <dt>Port</dt>
        <dd>{current.port ?? "whichever the app opens"}</dd>
        {current.url && (
          <>
            <dt>Link</dt>
            <dd>{current.url}</dd>
          </>
        )}
        <dt>Gives up after</dt>
        <dd>{current.readyTimeoutSeconds} s without an open port</dd>
      </dl>
      <p className="hint">Folder, port, link, environment variables and the time limit are set under "run" in factory.config.json.</p>
    </details>
  );
}

/** The app's output, following the newest line unless the reader has scrolled up. */
function AppLog({ target, base, signal }: { target: string; base: string; signal: number }) {
  const [lines, setLines] = useState<AppLogLine[]>([]);
  const cursor = useRef(0);
  const pane = useRef<HTMLPreElement>(null);
  const follow = useRef(true);

  useEffect(() => {
    cursor.current = 0;
    setLines([]);
  }, [target]);

  useEffect(() => {
    let live = true;
    load<AppLogs>(`${base}/logs?after=${cursor.current}`).then((r) => {
      if (!live || r.state !== "ready" || r.data.next === cursor.current) return;
      cursor.current = r.data.next;
      setLines((old) => [...old, ...r.data.lines].slice(-KEEP_LINES));
    });
    return () => {
      live = false;
    };
  }, [base, signal, target]);

  useLayoutEffect(() => {
    const el = pane.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  }, [lines]);

  return (
    <div className="app-log-wrap">
      <h4 className="section-title">Output</h4>
      <pre
        ref={pane}
        className="app-log"
        tabIndex={0}
        aria-label="What the app printed"
        onScroll={(e) => {
          const el = e.currentTarget;
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        }}
      >
        {lines.length ? lines.map((l) => <span key={l.n} className="app-log-line">{l.text}{"\n"}</span>) : "Nothing yet. Start the app and its output shows here."}
      </pre>
    </div>
  );
}
