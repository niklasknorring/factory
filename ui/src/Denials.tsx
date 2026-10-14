import { useEffect, useState } from "react";
import { suggestPatterns, type PartSuggestion } from "../../src/core/tool-pattern.ts";
import type { LoopTools } from "../../src/server/app.ts";
import { load, post } from "./api.ts";

type Denial = { tool: string; summary: string };

/**
 * Tool calls headless mode refused, each with a pattern that would let it through next time.
 * Allowing edits the target's factory.config.json and commits only that file.
 */
export function Denials({
  target,
  loop,
  agent,
  denials,
  running,
}: {
  target: string;
  loop: string;
  /** The run's agent; suggestions use its permission syntax. */
  agent: string;
  denials: Denial[];
  running: boolean;
}) {
  const [tools, setTools] = useState<LoopTools | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    load<LoopTools>(`/api/targets/${encodeURIComponent(target)}/loops/${encodeURIComponent(loop)}/tools`).then((r) =>
      setTools(r.state === "ready" ? r.data : null),
    );
  }, [target, loop, version]);

  return (
    <div className="denials">
      <ul>
        {denials.map((d, i) => (
          <DenialRow
            key={i}
            target={target}
            loop={loop}
            agent={agent}
            denial={d}
            tools={tools}
            running={running}
            onAllowed={() => setVersion((v) => v + 1)}
          />
        ))}
      </ul>
      <p className="hint">
        Headless runs can't ask for approval. Allowing a pattern adds it to the loop's allowedTools in{" "}
        {target}'s factory.config.json and commits that file.
      </p>
    </div>
  );
}

function DenialRow({
  target,
  loop,
  agent,
  denial,
  tools,
  running,
  onAllowed,
}: {
  target: string;
  loop: string;
  agent: string;
  denial: Denial;
  tools: LoopTools | null;
  running: boolean;
  onAllowed: () => void;
}) {
  const parts = suggestPatterns(denial.tool, denial.summary, agent);
  return (
    <li className="denial">
      <span className="denial-call">
        <strong>{denial.tool}</strong> <code>{firstLine(denial.summary)}</code>
      </span>
      {parts.length === 0 ? (
        <span className="hint">Every part of this is read-only; there is nothing to allow.</span>
      ) : (
        <ul className="denial-parts">
          {parts.map((p, i) => (
            <PartRow key={i} target={target} loop={loop} part={p} tools={tools} running={running} onAllowed={onAllowed} />
          ))}
        </ul>
      )}
    </li>
  );
}

function PartRow({
  target,
  loop,
  part,
  tools,
  running,
  onAllowed,
}: {
  target: string;
  loop: string;
  part: PartSuggestion;
  tools: LoopTools | null;
  running: boolean;
  onAllowed: () => void;
}) {
  const [pattern, setPattern] = useState(part.pattern ?? "");
  const [state, setState] = useState<{ busy?: boolean; error?: string; commit?: string | null }>({});
  const allowed = !!pattern && tools?.allowedTools.includes(pattern);
  const deniedOnPurpose = !!pattern && tools?.disallowedTools.includes(pattern);

  const allow = async () => {
    setState({ busy: true });
    const r = await post<{ changed: boolean; commit: string | null }>(`/api/targets/${encodeURIComponent(target)}/allow`, {
      pattern,
      loop,
    });
    if (r.state === "ready") {
      setState({ commit: r.data.commit });
      onAllowed();
    } else setState({ error: r.state === "error" ? r.errors[0] : "Allowing failed." });
  };

  return (
    <li className="denial-part">
      <code className="part-text">{firstLine(part.part)}</code>
      {part.pattern === null ? (
        <span className="hint">Nothing suggested: {part.reason}.</span>
      ) : (
        <>
          {part.warning && <span className="warn">{part.warning}</span>}
          <span className="denial-allow">
            <label>
              <span className="visually-hidden">Pattern to allow</span>
              <input value={pattern} onChange={(e) => setPattern(e.target.value)} spellCheck={false} />
            </label>
            {allowed ? (
              <span className="allowed">Allowed{state.commit ? ` in ${state.commit}` : ""}</span>
            ) : deniedOnPurpose ? (
              <span className="warn">Denied on purpose in factory.config.json</span>
            ) : (
              <button
                type="button"
                onClick={allow}
                disabled={!pattern || state.busy || running}
                title={running ? "Allow after the run ends" : undefined}
              >
                {state.busy ? "Allowing…" : "Allow in future runs"}
              </button>
            )}
          </span>
        </>
      )}
      {state.error && (
        <span className="run-error" role="alert">
          {state.error}
        </span>
      )}
    </li>
  );
}

const firstLine = (s: string) => {
  const line = s.split("\n")[0]!;
  return line.length > 160 ? `${line.slice(0, 160)}…` : line;
};
