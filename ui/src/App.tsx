import { useEffect, useState } from "react";
import { load, type Load, type TargetView } from "./api.ts";
import { TargetArea } from "./TargetArea.tsx";
import { usePlace } from "./nav.ts";
import { Rail } from "./Rail.tsx";

export function App() {
  const [targets, setTargets] = useState<Load<TargetView[]>>({ state: "loading" });
  const [place, go] = usePlace();

  useEffect(() => {
    load<TargetView[]>("/api/targets").then(setTargets);
  }, []);

  // Default to the first usable target once the list arrives.
  useEffect(() => {
    if (targets.state !== "ready" || (place.target && targets.data.some((t) => t.name === place.target))) return;
    const first = targets.data.find((t) => t.contract?.state === "valid") ?? targets.data[0];
    if (first) go({ target: first.name, view: "board", issue: null }, "replace");
  }, [targets, place.target]);

  const target = targets.state === "ready" ? (targets.data.find((t) => t.name === place.target) ?? null) : null;

  return (
    <div className="shell">
      <Rail targets={targets} selected={place.target} onSelect={(name) => go({ target: name, view: "board", issue: null })} />
      <TargetArea target={target} place={place} go={go} />
    </div>
  );
}
