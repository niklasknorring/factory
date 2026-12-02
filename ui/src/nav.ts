import { useEffect, useState } from "react";

/** Where the UI is. Lives in the URL so reloads, links and the back button all work. */
export type View = "board" | "queue" | "inbox" | "runs" | "new" | "push" | "skills" | "bootstrap" | "project-chat" | "run";
export type Place = { target: string | null; view: View; issue: string | null; run?: string | null; draft?: string | null; /** The new-project job being watched. */ job?: string | null };

function read(): Place {
  const q = new URLSearchParams(location.search);
  const v = q.get("view");
  const view = v === "queue" || v === "inbox" || v === "runs" || v === "new" || v === "push" || v === "skills" || v === "bootstrap" || v === "project-chat" || v === "run" ? v : "board";
  return { target: q.get("target"), view, issue: q.get("issue"), run: q.get("run"), draft: q.get("draft"), job: q.get("job") };
}

export function href(p: Place): string {
  const q = new URLSearchParams();
  if (p.target) q.set("target", p.target);
  if (p.view !== "board") q.set("view", p.view);
  if (p.issue) q.set("issue", p.issue);
  if (p.run) q.set("run", p.run);
  if (p.draft) q.set("draft", p.draft);
  if (p.job) q.set("job", p.job);
  const s = q.toString();
  return s ? `?${s}` : location.pathname;
}

export function usePlace(): [Place, (p: Place, mode?: "push" | "replace") => void] {
  const [place, setPlace] = useState(read);
  useEffect(() => {
    const onPop = () => setPlace(read());
    addEventListener("popstate", onPop);
    return () => removeEventListener("popstate", onPop);
  }, []);
  const go = (p: Place, mode: "push" | "replace" = "push") => {
    history[mode === "push" ? "pushState" : "replaceState"](null, "", href(p));
    setPlace(p);
    if (mode === "push") scrollTo(0, 0);
  };
  return [place, go];
}

/** Props for an <a> that navigates in-app but still behaves as a link (new tab, copy link). */
export function linkTo(p: Place, go: (p: Place) => void) {
  return {
    href: href(p),
    onClick: (e: React.MouseEvent) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
      e.preventDefault();
      go(p);
    },
  };
}
