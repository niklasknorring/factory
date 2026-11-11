import { useEffect, useState } from "react";
import { load, post, type Load } from "./api.ts";
import type { BranchesView } from "../../src/driver/branches.ts";

/**
 * Which branch the factory works on, for contracts that allow work branches. Switching and creating
 * happen here, so nothing is typed into a terminal. Runs, the backlog and pushes follow the branch.
 */
export function BranchBar({ target, signal, canSwitch }: { target: string; signal: number; canSwitch: boolean }) {
  const [view, setView] = useState<Load<BranchesView>>({ state: "loading" });
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const [state, setState] = useState<{ busy?: boolean; error?: string }>({});
  const url = `/api/targets/${encodeURIComponent(target)}/branches`;

  useEffect(() => {
    let live = true;
    load<BranchesView>(url).then((v) => live && setView((old) => (v.state === "error" && old.state === "ready" ? old : v)));
    return () => {
      live = false;
    };
  }, [url, signal]);

  if (view.state !== "ready") return view.state === "error" ? <p className="run-error">{view.errors[0]}</p> : null;
  const v = view.data;
  const prefix = v.patterns[0]?.split("*")[0] ?? "";

  const change = async (body: { name: string; create: boolean }) => {
    setState({ busy: true });
    const r = await post<BranchesView>(`/api/targets/${encodeURIComponent(target)}/branch`, body);
    if (r.state === "ready") {
      setView(r);
      setState({});
      setNaming(false);
      setName("");
    } else setState({ error: r.state === "error" ? r.errors[0] : "Switching failed." });
  };

  const known = v.local.includes(v.current);
  return (
    <section className="branch-bar" aria-label="Branch">
      <label htmlFor="branch-select">Branch</label>
      <select id="branch-select" value={v.current} disabled={!canSwitch || state.busy} onChange={(e) => change({ name: e.target.value, create: false })}>
        {!known && <option value={v.current}>{v.current} (not allowed here)</option>}
        {v.local.map((b) => (
          <option key={b} value={b}>
            {b === v.base ? `${b} (base)` : b}
          </option>
        ))}
      </select>
      {naming ? (
        <form
          className="branch-new"
          onSubmit={(e) => {
            e.preventDefault();
            void change({ name: name.trim(), create: true });
          }}
        >
          <label htmlFor="branch-name" className="visually-hidden">
            New branch name
          </label>
          <input id="branch-name" value={name} placeholder={`${prefix}name`} autoFocus onChange={(e) => setName(e.target.value)} />
          <button type="submit" disabled={!canSwitch || !name.trim() || state.busy}>
            {state.busy ? "Creating…" : `Create from ${v.base}`}
          </button>
          <button type="button" className="quiet-button" onClick={() => setNaming(false)}>
            Cancel
          </button>
        </form>
      ) : (
        <button type="button" className="quiet-button" disabled={!canSwitch || state.busy} onClick={() => setNaming(true)}>
          New branch…
        </button>
      )}
      {state.error && (
        <span className="run-error" role="alert">
          {state.error}
        </span>
      )}
    </section>
  );
}
