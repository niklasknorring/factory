import { useEffect, useState } from "react";
import {
  fmtClock,
  fmtPct,
  fmtSpan,
  fmtUsage,
  litCells,
  load,
  windowView,
  type AgentLimitsView,
  type LimitWindow,
  type Load,
  type WindowSpend,
} from "./api.ts";
import { Lamp } from "./Lamp.tsx";

const POLL_MS = 30_000;
/** One cell per 5 %: coarse enough to read at a glance, fine enough to see a run move it. */
const CELLS = 20;

/** Each agent's provider quota, as `/usage` shows it for Claude, plus what the factory's runs took of it. */
export function AgentLimits() {
  const [data, setData] = useState<Load<AgentLimitsView[]>>({ state: "loading" });
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    let alive = true;
    const tick = async () => {
      const next = await load<AgentLimitsView[]>("/api/agents/limits");
      if (!alive) return;
      setData(next);
      setNow(Date.now());
    };
    void tick();
    const timer = setInterval(() => void tick(), POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);

  return (
    <section className="limits" aria-labelledby="limits-heading">
      <h2 className="rail-heading" id="limits-heading">
        Agent limits
      </h2>
      {data.state === "loading" && <p className="hint">Reading limits…</p>}
      {data.state === "error" && <p className="hint">{data.errors[0]}</p>}
      {data.state === "ready" && data.data.map((a) => <AgentBlock key={a.agent} a={a} now={now} />)}
    </section>
  );
}

function AgentBlock({ a, now }: { a: AgentLimitsView; now: number }) {
  return (
    <div className="limits-agent">
      <h3 className="limits-agent-name">{a.label}</h3>
      {a.error && <p className="hint">{a.error}</p>}
      {!a.error && !a.reading && (
        <p className="hint">No reading yet. {a.label} reports its limits during a run or a chat; the next one fills this in.</p>
      )}
      {a.reading?.windows.map((w) => (
        <Gauge key={w.id} w={w} spend={a.spend.find((s) => s.windowId === w.id)} now={now} />
      ))}
      {a.reading && a.reading.facts.length > 0 && (
        <dl className="limits-read">
          {a.reading.facts.map((f) => (
            <Row key={f.label} k={f.label} v={f.value} />
          ))}
        </dl>
      )}
      {a.at && (
        <p className="limits-source">
          From {a.source}, {fmtSpan(now - Date.parse(a.at))} ago
        </p>
      )}
    </div>
  );
}

function Gauge({ w, spend, now }: { w: LimitWindow; spend: WindowSpend | undefined; now: number }) {
  const v = windowView(w, now);
  const lit = litCells(w.used, CELLS);
  return (
    <div className={`gauge gauge-${v.tone}`}>
      <div className="gauge-head">
        <span className="gauge-label">{w.label}</span>
        <span className="gauge-pct">{fmtPct(w.used)}</span>
      </div>
      <div
        className="gauge-bar"
        role="meter"
        aria-label={`${w.label} used`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(w.used * 100)}
        aria-valuetext={`${fmtPct(w.used)} used, ${v.verdict.toLowerCase()}`}
      >
        {Array.from({ length: CELLS }, (_, i) => (
          <span key={i} className={i < lit ? "cell cell-on" : "cell"} />
        ))}
        {v.elapsed !== null && (
          <span className="gauge-tick" style={{ left: `${v.elapsed * 100}%` }} title={`${fmtPct(v.elapsed)} of the window has gone`} />
        )}
      </div>
      <dl className="limits-read">
        <div>
          <dt>Status</dt>
          <dd className="limits-status">
            <Lamp tone={v.tone} />
            {v.verdict}
          </dd>
        </div>
        {w.count && (
          <Row k="Used" v={`${w.count.used.toLocaleString("en-GB")} / ${w.count.total.toLocaleString("en-GB")}`} />
        )}
        {w.resetsAt && v.resetsInMs !== null && v.resetsInMs > 0 && (
          <Row k="Resets" v={`${fmtClock(w.resetsAt, now)}, in ${fmtSpan(v.resetsInMs)}`} />
        )}
        {v.elapsed !== null && <Row k="Elapsed" v={`${fmtPct(v.elapsed)} of the window`} />}
        {v.projected !== null && <Row k="Pace" v={`${fmtPct(v.projected)} at reset`} />}
        {spend && spend.runs > 0 && (
          <Row k="Factory runs" v={`${fmtUsage(spend.usage)} in ${spend.runs} run${spend.runs === 1 ? "" : "s"}`} />
        )}
      </dl>
    </div>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div>
      <dt>{k}</dt>
      <dd>{v}</dd>
    </div>
  );
}
