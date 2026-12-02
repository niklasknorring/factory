import { useEffect, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { agentLabel, fmtUsage, load, post, type BootstrapPage, type BootstrapStep, type BootstrapView, type Load } from "./api.ts";
import { Lamp } from "./Lamp.tsx";
import { linkTo, type Place } from "./nav.ts";
import { Problem } from "./Problem.tsx";

/**
 * Start a project from nothing: a name and a description, and the factory makes the folder, the git
 * repo and working starter code, then an agent writes the instructions, PRD and backlog. Progress is
 * a route of steps, each with its own lamp, so what is happening and what failed is never a guess.
 */
export function NewProjectPage({ place, go, signal }: { place: Place; go: (p: Place, mode?: "push" | "replace") => void; signal: number }) {
  const [page, setPage] = useState<Load<BootstrapPage>>({ state: "loading" });
  const [mode, setMode] = useState<"new" | "onboard">("new");

  useEffect(() => {
    let live = true;
    load<BootstrapPage>("/api/bootstrap").then((p) => live && setPage((old) => (p.state === "error" && old.state === "ready" ? old : p)));
    return () => {
      live = false;
    };
  }, [signal]);

  const at = (job: string | null): Place => ({ target: null, view: "bootstrap", issue: null, job });
  const jobs = page.state === "ready" ? page.data.jobs : [];
  const open = jobs.find((j) => j.id === place.job) ?? null;

  return (
    <main className="main new-project" aria-labelledby="project-title">
      <header className="main-header">
        <h2 id="project-title" className="target-title">
          New project
        </h2>
        <p className="new-intro">
          Start from scratch or bring an existing repository into the factory.
        </p>
      </header>

      {page.state === "error" && <Problem title="New projects can't be started here" errors={page.errors} />}

      {open ? (
        <>
          <a className="quiet-link" {...linkTo(at(null), go)}>
            Add another project
          </a>
          <JobView job={open} go={go} />
        </>
      ) : (
        page.state === "ready" && (
          <>
            <div className="project-modes" role="group" aria-label="How to add a project">
              <button type="button" aria-pressed={mode === "new"} onClick={() => setMode("new")}>
                <strong>Create new</strong><span>Start with a new folder and starter code</span>
              </button>
              <button type="button" aria-pressed={mode === "onboard"} onClick={() => setMode("onboard")}>
                <strong>Onboard existing</strong><span>Bring in a Git repository, from this machine or a URL</span>
              </button>
            </div>
            {mode === "new" ? <ProjectForm info={page.data.info} onStarted={(id) => go(at(id))} /> : <OnboardForm info={page.data.info} onStarted={(id) => go(at(id))} />}
          </>
        )
      )}

      {jobs.length > 0 && (
        <section aria-labelledby="jobs-title" className="jobs">
          <h3 id="jobs-title" className="section-title">
            Started from here
          </h3>
          <ul className="drafts">
            {jobs.map((j) => (
              <li key={j.id} aria-current={j.id === place.job ? "true" : undefined}>
                <a {...linkTo(at(j.id), go)} className="draft-link">
                  {j.name} <span className="job-kind">{j.kind === "onboard" ? "Existing repo" : "New project"}</span>
                </a>
                <span className="chat-when">
                  <Lamp tone={lampFor(j.status === "running" ? "running" : j.status === "done" ? "done" : "failed")} /> {STATUS_WORDS[j.status]}
                </span>
                <span />
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}

function OnboardForm({ info, onStarted }: { info: BootstrapPage["info"]; onStarted: (id: string) => void }) {
  const [source, setSource] = useState<"folder" | "url">("folder");
  const [path, setPath] = useState("");
  const [url, setUrl] = useState("");
  const [parent, setParent] = useState(info.parent);
  const [sshKey, setSshKey] = useState("");
  const [name, setName] = useState("");
  const [brief, setBrief] = useState("");
  const [agent, setAgent] = useState(info.agents.find((a) => !a.unavailable)?.name ?? "claude");
  const [state, setState] = useState<{ busy?: boolean; errors?: string[] }>({});
  const chosen = info.agents.find((a) => a.name === agent);
  const ssh = source === "url" && !/^https:/i.test(url.trim());
  const ready = (source === "folder" ? path.trim() : url.trim()) && !chosen?.unavailable && !state.busy;

  return (
    <form className="answer-form write-form project-form" aria-label="Onboard existing project" onSubmit={async (e) => {
      e.preventDefault();
      if (!ready) return;
      setState({ busy: true });
      const common = { name: name.trim(), brief: brief.trim(), agent };
      const body = source === "folder"
        ? { ...common, path: path.trim() }
        : { ...common, url: url.trim(), parent: parent.trim(), ...(ssh && sshKey ? { sshKey } : {}) };
      const result = await post<BootstrapView>("/api/onboard", body);
      if (result.state === "ready") onStarted(result.data.id);
      else setState({ errors: result.state === "error" ? result.errors : ["Starting failed."] });
    }}>
      <p className="hint">The agent reads the repository and writes its factory instructions, PRDs and backlog. The factory checks the result before adding it to the board.</p>
      <fieldset className="stack-options">
        <legend>Where is the repository?</legend>
        <label className="stack-option">
          <input type="radio" name="onboard-source" checked={source === "folder"} onChange={() => setSource("folder")} />
          <span className="stack-name">A folder on this machine</span>
        </label>
        <label className="stack-option">
          <input type="radio" name="onboard-source" checked={source === "url"} onChange={() => setSource("url")} />
          <span className="stack-name">A Git URL</span>
          <span className="stack-about">The factory clones it first.</span>
        </label>
      </fieldset>
      {source === "folder" ? (
        <span className="write-row">
          <label htmlFor="onboard-path">Repository path</label>
          <input id="onboard-path" value={path} placeholder="/path/to/repository" spellCheck={false} autoCapitalize="off" autoComplete="off" onChange={(e) => setPath(e.target.value)} />
        </span>
      ) : (
        <>
          <span className="write-row">
            <label htmlFor="onboard-url">Git URL</label>
            <input id="onboard-url" value={url} placeholder="git@github.com:owner/repo.git" spellCheck={false} autoCapitalize="off" autoComplete="off" onChange={(e) => setUrl(e.target.value)} />
          </span>
          {ssh && (
            <span className="write-row">
              <label htmlFor="onboard-key">SSH key</label>
              <select id="onboard-key" value={sshKey} onChange={(e) => setSshKey(e.target.value)}>
                <option value="">Default: ssh-agent and ~/.ssh/config</option>
                {info.sshKeys.map((k) => <option key={k.name} value={k.name}>~/.ssh/{k.name}</option>)}
              </select>
            </span>
          )}
          {ssh && <p className="hint">{info.sshKeys.length ? `Found ${info.sshKeys.length} key${info.sshKeys.length === 1 ? "" : "s"} in ~/.ssh. ` : "No keys found in ~/.ssh. "}The factory never reads a key's contents; ssh does. A key with a passphrase must be loaded in ssh-agent first.</p>}
          <span className="write-row">
            <label htmlFor="onboard-parent">Clone into</label>
            <input id="onboard-parent" value={parent} spellCheck={false} autoCapitalize="off" autoComplete="off" onChange={(e) => setParent(e.target.value)} />
          </span>
        </>
      )}
      <span className="write-row">
        <label htmlFor="onboard-name">Target name</label>
        <input id="onboard-name" value={name} placeholder={source === "url" ? "Optional; defaults to the repository name" : "Optional; defaults to folder name"} spellCheck={false} autoCapitalize="off" autoComplete="off" onChange={(e) => setName(e.target.value)} />
      </span>
      <label htmlFor="onboard-brief">What should it become? <span className="hint">(optional)</span></label>
      <textarea id="onboard-brief" value={brief} rows={4} placeholder="Add context or priorities for the backlog, if you have them." onChange={(e) => setBrief(e.target.value)} />
      <span className="write-row">
        <label htmlFor="onboard-agent">Agent</label>
        <select id="onboard-agent" value={agent} onChange={(e) => setAgent(e.target.value)}>
          {info.agents.map((a) => <option key={a.name} value={a.name} disabled={!!a.unavailable}>{agentLabel(a.name)}{a.unavailable ? " (not installed)" : ""}</option>)}
        </select>
      </span>
      {chosen?.unavailable && <p className="run-error">{chosen.unavailable}</p>}
      <p className="hint">{source === "url" ? "A fresh clone is clean. " : "Use a clean working tree. "}The agent may run the repository's checks and commit onboarding files on the current branch. Nothing is pushed or deployed.</p>
      <span className="answer-actions">
        <button type="submit" disabled={!ready}>{state.busy ? "Starting…" : source === "url" ? "Clone and onboard" : "Onboard project"}</button>
      </span>
      {state.errors && <Problem title="The repository can't be onboarded yet" errors={state.errors} />}
    </form>
  );
}

const STATUS_WORDS: Record<BootstrapView["status"], string> = { running: "Running", done: "Ready", failed: "Failed", stopped: "Stopped" };

function lampFor(state: BootstrapStep["state"]) {
  switch (state) {
    case "running":
      return "running" as const;
    case "done":
      return "ready" as const;
    case "failed":
      return "stop" as const;
    case "skipped":
      return "done" as const;
    default:
      return "idle" as const;
  }
}

const STEP_WORDS: Record<BootstrapStep["state"], string> = { pending: "Waiting", running: "Working", done: "Done", failed: "Failed", skipped: "Not needed" };

function ProjectForm({ info, onStarted }: { info: BootstrapPage["info"]; onStarted: (id: string) => void }) {
  const [name, setName] = useState("");
  const [brief, setBrief] = useState("");
  const [stack, setStack] = useState(info.stacks[0]?.id ?? "auto");
  const [agent, setAgent] = useState(info.agents.find((a) => !a.unavailable)?.name ?? "claude");
  const [parent, setParent] = useState(info.parent);
  const [state, setState] = useState<{ busy?: boolean; errors?: string[] }>({});

  const chosen = info.agents.find((a) => a.name === agent);
  const where = `${parent.replace(/\/+$/, "")}/${name.trim() || "<name>"}`;
  const ready = name.trim() && brief.trim() && !chosen?.unavailable && !state.busy;

  const submit = async () => {
    setState({ busy: true });
    const r = await post<BootstrapView>("/api/bootstrap", { name: name.trim(), brief: brief.trim(), stack, agent, parent: parent.trim() });
    if (r.state === "ready") onStarted(r.data.id);
    else setState({ errors: r.state === "error" ? r.errors : ["Starting failed."] });
  };

  return (
    <form
      className="answer-form write-form project-form"
      aria-label="New project"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) void submit();
      }}
    >
      <span className="write-row">
        <label htmlFor="project-name">Name</label>
        <input id="project-name" value={name} placeholder="e.g. padel-scores" spellCheck={false} autoCapitalize="off" autoComplete="off" onChange={(e) => setName(e.target.value)} />
      </span>

      <label htmlFor="project-brief">What is it for?</label>
      <textarea
        id="project-brief"
        value={brief}
        rows={6}
        placeholder="Who uses it, and what should it do first? A few sentences are enough; the agent records what it assumes."
        onChange={(e) => setBrief(e.target.value)}
      />

      <fieldset className="stack-options">
        <legend>Starter code</legend>
        {info.stacks.map((s) => (
          <label key={s.id} className="stack-option">
            <input type="radio" name="stack" value={s.id} checked={stack === s.id} onChange={() => setStack(s.id)} />
            <span className="stack-name">{s.label}</span>
            <span className="stack-about">{s.description}</span>
          </label>
        ))}
      </fieldset>

      <span className="write-row">
        <label htmlFor="project-agent">Agent</label>
        <select id="project-agent" value={agent} onChange={(e) => setAgent(e.target.value)}>
          {info.agents.map((a) => (
            <option key={a.name} value={a.name} disabled={!!a.unavailable}>
              {agentLabel(a.name)}
              {a.unavailable ? " (not installed)" : ""}
            </option>
          ))}
        </select>
      </span>
      {chosen?.unavailable && <p className="run-error">{chosen.unavailable}</p>}

      <span className="write-row">
        <label htmlFor="project-parent">Location</label>
        <input id="project-parent" value={parent} spellCheck={false} autoCapitalize="off" autoComplete="off" onChange={(e) => setParent(e.target.value)} />
      </span>
      <p className="hint where">Creates {where}</p>

      <span className="answer-actions">
        <button type="submit" disabled={!ready}>
          {state.busy ? "Starting…" : "Create project"}
        </button>
        <span className="hint">Installs dependencies from the package registry. Nothing is pushed or deployed.</span>
      </span>
      {state.errors && (
        <Problem title="The project can't be started yet" errors={state.errors} />
      )}
    </form>
  );
}

function JobView({ job, go }: { job: BootstrapView; go: (p: Place) => void }) {
  const [stopping, setStopping] = useState(false);
  const agentStep = job.steps.find((s) => s.id === "agent");
  const last = job.activity.at(-1);

  return (
    <article className="job" aria-labelledby="job-title" aria-live="polite">
      <header className="job-head">
        <h3 id="job-title" className="issue-title">
          {job.name}
        </h3>
        <p className="job-where">{job.path}</p>
        <p className="job-status">
          <Lamp tone={lampFor(job.status === "running" ? "running" : job.status === "done" ? "done" : "failed")} />
          {job.status === "running" && (last && agentStep?.state === "running" ? `Agent is working: ${last}` : "Working")}
          {job.status === "done" && "Ready. The project is on the board."}
          {job.status === "failed" && "Stopped by a problem"}
          {job.status === "stopped" && "Stopped"}
          {job.usage && <span className="job-usage"> Used {fmtUsage(job.usage)}.</span>}
        </p>
      </header>

      <ol className="route">
        {job.steps.map((s) => (
          <li key={s.id} data-state={s.state}>
            <Lamp tone={lampFor(s.state)} />
            <span className="route-label">{s.label}</span>
            <span className="route-state">
              {STEP_WORDS[s.state]}
              {s.detail ? `. ${s.detail}` : ""}
            </span>
          </li>
        ))}
      </ol>

      {job.status === "running" && agentStep?.state === "running" && (
        <button
          type="button"
          className="quiet-button"
          disabled={stopping}
          onClick={async () => {
            setStopping(true);
            await post(`/api/bootstrap/${job.id}/stop`, {});
          }}
        >
          {stopping ? "Stopping…" : "Stop the agent"}
        </button>
      )}

      {job.error && (
        <section className="problem" role="alert">
          <h3>What went wrong</h3>
          <p className="job-error">{job.error}</p>
        </section>
      )}

      {job.status === "done" && (
        <p>
          <a className="open-board" {...linkTo({ target: job.name, view: "board", issue: null }, go)}>
            Open the board
          </a>
        </p>
      )}

      {job.text && (
        <section aria-labelledby="report-title">
          <h4 id="report-title" className="section-title">
            {job.status === "running" ? "The agent so far" : "The agent's report"}
          </h4>
          <div className="prose job-report">
            <Markdown remarkPlugins={[remarkGfm]}>{job.text}</Markdown>
          </div>
        </section>
      )}

      {job.checks && (
        <section aria-labelledby="checks-title">
          <h4 id="checks-title" className="section-title">
            The factory's own checks
          </h4>
          <ul className="job-checks">
            {job.checks.map((c) => (
              <li key={c.name}>
                <Lamp tone={c.ok ? "ready" : "stop"} />
                <span>
                  {c.name}: {c.detail}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </article>
  );
}
