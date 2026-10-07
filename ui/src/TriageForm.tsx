import { useEffect, useState } from "react";
import { post, statusLabel } from "./api.ts";

/** Set an issue's status and/or leave a dated note; the factory commits it as one backlog commit. */
export function TriageForm({
  target,
  issue,
  status,
  statuses,
  canEdit,
}: {
  target: string;
  issue: string;
  status: string | null;
  statuses: string[];
  canEdit: boolean;
}) {
  const [chosen, setChosen] = useState(status ?? "");
  const [note, setNote] = useState("");
  const [state, setState] = useState<{ busy?: boolean; error?: string; commit?: string }>({});

  // The file changed on disk (our own commit or someone else's): start again from what it says now.
  useEffect(() => {
    setChosen(status ?? "");
  }, [issue, status]);

  const changes = chosen !== "" && chosen !== status;
  const hasNote = note.trim() !== "";
  const label = changes && hasNote ? "Save status and note" : changes ? "Save status" : "Add note";

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setState({ busy: true });
    const r = await post<{ commit: string }>(`/api/targets/${encodeURIComponent(target)}/triage`, {
      issue,
      ...(changes ? { status: chosen } : {}),
      ...(hasNote ? { note } : {}),
    });
    if (r.state === "ready") {
      setNote("");
      setState({ commit: r.data.commit });
    } else setState({ error: r.state === "error" ? r.errors[0] : "Saving failed." });
  };

  if (statuses.length === 0) return null;

  return (
    <form className="answer-form triage-form" onSubmit={save} aria-label="Triage this issue">
      <span className="triage-row">
        <label htmlFor="triage-status">Status</label>
        <select id="triage-status" value={chosen} onChange={(e) => setChosen(e.target.value)}>
          {status === null && <option value="">No status line</option>}
          {statuses.map((s) => (
            <option key={s} value={s}>
              {statusLabel(s)}
              {s === status ? " (now)" : ""}
            </option>
          ))}
        </select>
      </span>
      <label htmlFor="triage-note">Note for the issue (optional)</label>
      <textarea id="triage-note" value={note} onChange={(e) => setNote(e.target.value)} rows={2} />
      <span className="answer-actions">
        <button type="submit" disabled={(!changes && !hasNote) || state.busy || !canEdit}>
          {state.busy ? "Saving…" : label}
        </button>
        {!canEdit && <span className="hint">A run is active on this target; change issues when it is over.</span>}
        {state.commit && (
          <span className="allowed" role="status">
            Saved in {state.commit}.
          </span>
        )}
        {state.error && (
          <span className="run-error" role="alert">
            {state.error}
          </span>
        )}
      </span>
    </form>
  );
}
