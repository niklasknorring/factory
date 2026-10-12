import { useEffect, useState } from "react";
import { load, type Load, type TargetView } from "./api.ts";
import { TargetArea } from "./TargetArea.tsx";
import { useLive } from "./live.ts";
import { usePlace } from "./nav.ts";
import { Rail } from "./Rail.tsx";

export function App() {
  const [targets, setTargets] = useState<Load<TargetView[]>>({ state: "loading" });
  const [place, go] = usePlace();

  // Bumped when the selected target's backlog changes on disk; views refetch on it.
  const [version, setVersion] = useState(0);
  const [targetsVersion, setTargetsVersion] = useState(0);
  const [runSignal, setRunSignal] = useState(0);
  const [chatSignal, setChatSignal] = useState(0);

  useEffect(() => {
    load<TargetView[]>("/api/targets").then((t) =>
      // Keep showing the old list if a background refresh fails.
      setTargets((old) => (t.state === "error" && old.state === "ready" ? old : t)),
    );
  }, [targetsVersion]);

  const live = useLive((e) => {
    if (e.type === "targets-changed" || e.type === "resync") setTargetsVersion((v) => v + 1);
    if (e.type === "resync" || (e.type === "backlog-changed" && e.target === place.target)) setVersion((v) => v + 1);
    // Intake drafts are chats too; the New issue page lists them, so any of this target's counts.
    const intake = e.type === "chat-changed" && e.target === place.target && place.view === "new" && e.issue.startsWith("intake:");
    if (e.type === "resync" || intake || (e.type === "chat-changed" && e.target === place.target && e.issue === place.issue)) {
      setChatSignal((n) => n + 1);
    }
    if (e.type === "resync" || e.type === "run-changed" || e.type === "drain-changed") {
      setRunSignal((n) => n + 1);
      setTargetsVersion((v) => v + 1);
    }
  });

  // Default to the first usable target once the list arrives.
  useEffect(() => {
    if (targets.state !== "ready" || (place.target && targets.data.some((t) => t.name === place.target))) return;
    const first = targets.data.find((t) => t.contract?.state === "valid") ?? targets.data[0];
    if (first) go({ target: first.name, view: "board", issue: null }, "replace");
  }, [targets, place.target]);

  const target = targets.state === "ready" ? (targets.data.find((t) => t.name === place.target) ?? null) : null;

  return (
    <div className="shell">
      <Rail targets={targets} live={live} selected={place.target} go={go} />
      <TargetArea target={target} place={place} go={go} version={version} runSignal={runSignal} chatSignal={chatSignal} />
    </div>
  );
}
