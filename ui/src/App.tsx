import { useEffect, useState } from "react";
import { load, type Load, type TargetView } from "./api.ts";
import { TargetArea } from "./TargetArea.tsx";
import { useLive } from "./live.ts";
import { usePlace } from "./nav.ts";
import { Rail } from "./Rail.tsx";
import { NewProjectPage } from "./NewProjectPage.tsx";
import { PROJECT_CHAT_KEY } from "../../src/core/chat-keys.ts";

export function App() {
  const [targets, setTargets] = useState<Load<TargetView[]>>({ state: "loading" });
  const [place, go] = usePlace();

  // Bumped when the selected target's backlog changes on disk; views refetch on it.
  const [version, setVersion] = useState(0);
  const [targetsVersion, setTargetsVersion] = useState(0);
  const [runSignal, setRunSignal] = useState(0);
  const [chatSignal, setChatSignal] = useState(0);
  const [projectSignal, setProjectSignal] = useState(0);
  const [appSignal, setAppSignal] = useState(0);
  const [appLogSignal, setAppLogSignal] = useState(0);

  useEffect(() => {
    // Run events arrive in bursts (a drain hands over from one run to the next within
    // milliseconds), so several fetches overlap. Ignore any response that is no longer the
    // latest request, or an older snapshot can land last and leave a finished run "Running now".
    let stale = false;
    load<TargetView[]>("/api/targets").then((t) => {
      if (stale) return;
      // Keep showing the old list if a background refresh fails.
      setTargets((old) => (t.state === "error" && old.state === "ready" ? old : t));
    });
    return () => {
      stale = true;
    };
  }, [targetsVersion]);

  const live = useLive((e) => {
    if (e.type === "targets-changed" || e.type === "resync") setTargetsVersion((v) => v + 1);
    if (e.type === "resync" || (e.type === "backlog-changed" && e.target === place.target)) setVersion((v) => v + 1);
    // Intake drafts are chats too; the New issue page lists them, so any of this target's counts.
    const intake = e.type === "chat-changed" && e.target === place.target && place.view === "new" && e.issue.startsWith("intake:");
    const projectChat = e.type === "chat-changed" && e.target === place.target && place.view === "project-chat" && e.issue === PROJECT_CHAT_KEY;
    if (e.type === "resync" || intake || projectChat || (e.type === "chat-changed" && e.target === place.target && e.issue === place.issue)) {
      setChatSignal((n) => n + 1);
    }
    if (e.type === "resync" || e.type === "bootstrap-changed") setProjectSignal((n) => n + 1);
    // Any target's app moves its lamp in the rail; only the open target's page needs the detail.
    if (e.type === "resync" || e.type === "app-changed") {
      setTargetsVersion((v) => v + 1);
      if (e.type === "resync" || e.target === place.target) setAppSignal((n) => n + 1);
    }
    if (e.type === "resync" || (e.type === "app-log" && e.target === place.target)) setAppLogSignal((n) => n + 1);
    if (e.type === "resync" || e.type === "run-changed" || e.type === "drain-changed") {
      setRunSignal((n) => n + 1);
      setTargetsVersion((v) => v + 1);
    }
  });

  // Default to the first usable target once the list arrives.
  useEffect(() => {
    // The New project page belongs to no target; leave it alone.
    if (place.view === "bootstrap" || targets.state !== "ready" || (place.target && targets.data.some((t) => t.name === place.target))) return;
    const first = targets.data.find((t) => t.contract?.state === "valid") ?? targets.data[0];
    if (first) go({ target: first.name, view: "board", issue: null }, "replace");
  }, [targets, place.target, place.view]);

  const target = targets.state === "ready" ? (targets.data.find((t) => t.name === place.target) ?? null) : null;

  return (
    <div className="shell">
      <Rail targets={targets} live={live} selected={place.target} view={place.view} go={go} groupsVersion={targetsVersion} />
      {place.view === "bootstrap" ? (
        <NewProjectPage place={place} go={go} signal={projectSignal} />
      ) : (
        <TargetArea target={target} place={place} go={go} version={version} runSignal={runSignal} chatSignal={chatSignal} appSignal={appSignal} appLogSignal={appLogSignal} />
      )}
    </div>
  );
}
