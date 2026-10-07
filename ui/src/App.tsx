import { useEffect, useState } from "react";
import { load, type Load, type TargetView } from "./api.ts";
import { Board } from "./Board.tsx";
import { Rail } from "./Rail.tsx";

/** The selected target lives in the URL (?target=name) so a reload keeps it. */
function targetFromUrl(): string | null {
  return new URLSearchParams(location.search).get("target");
}

export function App() {
  const [targets, setTargets] = useState<Load<TargetView[]>>({ state: "loading" });
  const [selected, setSelected] = useState<string | null>(targetFromUrl);

  useEffect(() => {
    load<TargetView[]>("/api/targets").then(setTargets);
  }, []);

  // Default to the first usable target once the list arrives.
  useEffect(() => {
    if (targets.state !== "ready" || (selected && targets.data.some((t) => t.name === selected))) return;
    const first = targets.data.find((t) => t.contract?.state === "valid") ?? targets.data[0];
    if (first) setSelected(first.name);
  }, [targets, selected]);

  const select = (name: string) => {
    setSelected(name);
    history.replaceState(null, "", `?target=${encodeURIComponent(name)}`);
  };

  const target = targets.state === "ready" ? (targets.data.find((t) => t.name === selected) ?? null) : null;

  return (
    <div className="shell">
      <Rail targets={targets} selected={selected} onSelect={select} />
      <Board target={target} />
    </div>
  );
}
