import { useEffect, useState } from "react";
import { agentUsageUnit, fmtUsage, post, type BacklogPlan, type DrainView } from "./api.ts";
import { Lamp } from "./Lamp.tsx";
import { linkTo, type Place } from "./nav.ts";
import { PushWhenDone, usePushWhenDone } from "./PushWhenDone.tsx";

const ALL = "";

/**
 * Run the ready issues one after another: a whole feature (an epic) or the whole backlog.
 * Anything that doesn't end done stops it; limits and a pause stop it between issues.
 */
export function DrainPanel({
  target,
  plan,
  drain,
  agent,
  canStart,
  pushable,
  go,
}: {
  target: string;
  plan: BacklogPlan;
  drain: DrainView | null;
  /** The issue loop's agent: the spending limit is in its unit. */
  agent: string;
  canStart: boolean;
  /** The target's contract opts in to pushing. */
  pushable: boolean;
  go: (p: Place) => void;
}) {
  const active = drain && drain.state !== "stopped";
  return (
    <section className="drain" aria-labelledby="drain-title">
      <h3 id="drain-title">Run one after another</h3>
      {active ? <Progress target={target} drain={drain} go={go} /> : canStart && <DrainForm target={target} plan={plan} agent={agent} pushable={pushable} />}
      {drain && drain.state === "stopped" && <LastDrain target={target} drain={drain} go={go} />}
    </section>
  );
}

function scopeName(feature: string | null) {
  return feature === null ? "all features" : feature;
}

/** ".scratch/x/issues/02-two.md escalated" → "02-two.md escalated". */
const shortPaths = (text: string) => text.replace(/\S+\/([^/\s]+\.md)/g, "$1");

function tally(d: DrainView) {
  const done = d.runs.filter((r) => r.status === "done").length;
  const escalated = d.runs.filter((r) => r.status === "escalated").length;
  const spent = d.usage.length ? d.usage.map(fmtUsage).join(" and ") : "nothing";
  return `${done} done, ${escalated} escalated, ${d.remaining} still ready, ${spent} spent`;
}

function Progress({ target, drain, go }: { target: string; drain: DrainView; go: (p: Place) => void }) {
  const [error, setError] = useState<string | null>(null);
  const pause = async () => {
    const r = await post(`/api/targets/${encodeURIComponent(target)}/drain/pause`, {});
    setError(r.state === "error" ? (r.errors[0] ?? "Pausing failed.") : null);
  };
  return (
    <div className="drain-progress">
      <p className="drain-line">
        <Lamp tone="running" />
        <span>
          Running {scopeName(drain.options.feature)}: {tally(drain)}.
        </span>
      </p>
      <p className="drain-actions">
        {drain.currentRun && (
          <a className="quiet-link" {...linkTo({ target, view: "board", issue: null, run: drain.currentRun }, go)}>
            Watch the current run
          </a>
        )}
        <span className="run-button">
          <button type="button" onClick={pause} disabled={drain.state === "pausing"}>
            {drain.state === "pausing" ? "Stops after this issue" : "Pause after this issue"}
          </button>
        </span>
        {error && <span className="run-error">{error}</span>}
      </p>
    </div>
  );
}

function LastDrain({ target, drain, go }: { target: string; drain: DrainView; go: (p: Place) => void }) {
  const clean = drain.runs.every((r) => r.status === "done");
  return (
    <div className="drain-last">
      <p className="drain-line">
        <Lamp tone={clean ? "done" : "stop"} />
        <span>
          The last run of {scopeName(drain.options.feature)} stopped: {shortPaths(drain.stopReason ?? "")}. {tally(drain)}.
        </span>
      </p>
      {drain.runs.length > 0 && (
        <ol className="drain-runs">
          {drain.runs.map((r) => (
            <li key={r.runId}>
              <a className="quiet-link" {...linkTo({ target, view: "board", issue: null, run: r.runId }, go)}>
                {r.issue.split("/").pop()}
              </a>{" "}
              <span className={r.status === "done" ? "drain-status" : "drain-status warn"}>{r.status}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function DrainForm({ target, plan, agent, pushable }: { target: string; plan: BacklogPlan; agent: string; pushable: boolean }) {
  const [pushWhenDone] = usePushWhenDone();
  const usd = agentUsageUnit(agent) === "usd";
  const byPath = new Map(plan.issues.map((i) => [i.path, i]));
  // Features with something that can run now, in pick order; the first is the default.
  const features = [...new Set(plan.pickOrder.map((p) => byPath.get(p)!.feature))];
  const ready = (f: string) => plan.issues.filter((i) => i.pick.state !== "not-pickable" && (f === ALL || i.feature === f)).length;

  const [feature, setFeature] = useState(features[0] ?? ALL);
  const [maxIssues, setMaxIssues] = useState("");
  const [maxCost, setMaxCost] = useState("");
  const [maxRequests, setMaxRequests] = useState("");
  const [maxMinutes, setMaxMinutes] = useState("");
  const [stopOnEscalation, setStopOnEscalation] = useState(true);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);

  // A feature that ran dry falls back to the next one that can run.
  useEffect(() => {
    if (feature !== ALL && !features.includes(feature)) setFeature(features[0] ?? ALL);
  }, [features.join("\n")]);

  if (features.length === 0) return null;

  const limit = (s: string) => (s.trim() === "" ? null : Number(s));
  const start = async () => {
    setBusy(true);
    const r = await post(`/api/targets/${encodeURIComponent(target)}/drain`, {
      feature: feature === ALL ? null : feature,
      maxIssues: limit(maxIssues),
      maxCostUsd: usd ? limit(maxCost) : null,
      maxPremiumRequests: usd ? null : limit(maxRequests),
      maxMinutes: limit(maxMinutes),
      stopOnEscalation,
      ...(pushable ? { pushWhenDone } : {}),
    });
    setBusy(false);
    setErrors(r.state === "error" ? r.errors : []);
  };

  const n = ready(feature);
  return (
    <form
      className="drain-form"
      onSubmit={(e) => {
        e.preventDefault();
        start();
      }}
    >
      <label className="drain-field">
        <span>Issues from</span>
        <select value={feature} onChange={(e) => setFeature(e.target.value)}>
          {features.map((f) => (
            <option key={f} value={f}>
              {f} ({ready(f)} ready)
            </option>
          ))}
          <option value={ALL}>All features ({ready(ALL)} ready)</option>
        </select>
      </label>
      <fieldset className="drain-limits">
        <legend>Stop after (empty for no limit)</legend>
        <label>
          <input type="number" min="1" step="1" inputMode="numeric" value={maxIssues} onChange={(e) => setMaxIssues(e.target.value)} /> issues
        </label>
        {usd ? (
          <label>
            $ <input type="number" min="0.01" step="0.01" inputMode="decimal" value={maxCost} onChange={(e) => setMaxCost(e.target.value)} /> spent
          </label>
        ) : (
          <label>
            <input type="number" min="0.01" step="0.01" inputMode="decimal" value={maxRequests} onChange={(e) => setMaxRequests(e.target.value)} /> premium
            requests
          </label>
        )}
        <label>
          <input type="number" min="1" step="1" inputMode="numeric" value={maxMinutes} onChange={(e) => setMaxMinutes(e.target.value)} /> minutes
        </label>
      </fieldset>
      <label className="drain-check">
        <input type="checkbox" checked={stopOnEscalation} onChange={(e) => setStopOnEscalation(e.target.checked)} />
        Stop when an issue escalates
      </label>
      {pushable && <PushWhenDone what="what was built" />}
      <p className="drain-actions">
        <span className="run-button">
          <button type="submit" disabled={busy}>
            {busy ? "Starting…" : `Run ${n === 1 ? "1 issue" : `${n} issues`} one after another`}
          </button>
        </span>
        <span className="hint">A failed, stopped or timed-out run always ends it.</span>
      </p>
      {errors.length > 0 && (
        <p className="run-refusal" role="alert">
          <strong>Not started.</strong>
          {errors.map((e) => (
            <span key={e}>{e}</span>
          ))}
        </p>
      )}
    </form>
  );
}
