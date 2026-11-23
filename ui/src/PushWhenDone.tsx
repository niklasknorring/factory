import { useEffect, useState } from "react";
import { load } from "./api.ts";

/**
 * Only for targets whose contract has `push`. The choice lives on the server, per target, so every way of
 * starting a run (Run button, drain, "file and run") honours it, and it survives reloads and other browsers.
 */
export function PushWhenDone({ target }: { target: string }) {
  const url = `/api/targets/${encodeURIComponent(target)}/push/auto`;
  const [on, setOn] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setOn(null);
    load<{ on: boolean }>(url).then((r) => {
      if (r.state === "ready") setOn(r.data.on);
      else if (r.state === "error") setError(r.errors.join(" "));
    });
  }, [url]);

  const change = async (next: boolean) => {
    setError(null);
    const before = on;
    setOn(next);
    try {
      const res = await fetch(url, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ on: next }) });
      if (!res.ok) throw new Error(`The server answered ${res.status}.`);
    } catch (e) {
      setOn(before);
      setError((e as Error).message);
    }
  };

  return (
    <label className="drain-check push-when-done">
      <input type="checkbox" checked={on === true} disabled={on === null} onChange={(e) => change(e.target.checked)} />
      Push automatically when a run ends done
      {error && <span className="run-error"> {error}</span>}
    </label>
  );
}
