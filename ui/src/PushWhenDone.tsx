import { useSyncExternalStore } from "react";

const KEY = "factory.pushWhenDone";
const listeners = new Set<() => void>();

// On unless the owner switched it off; shared by every run button on the page and remembered across reloads.
function read(): boolean {
  try {
    return localStorage.getItem(KEY) !== "0";
  } catch {
    return true;
  }
}

function write(on: boolean) {
  try {
    localStorage.setItem(KEY, on ? "1" : "0");
  } catch {
    // Not remembered; the change still applies to this page below.
  }
  listeners.forEach((l) => l());
}

export function usePushWhenDone(): [boolean, (on: boolean) => void] {
  const on = useSyncExternalStore(
    (l) => (listeners.add(l), () => void listeners.delete(l)),
    read,
  );
  return [on, write];
}

/** Only for targets whose contract has `push`: after a successful run, push it to the remote. */
export function PushWhenDone({ what }: { what: string }) {
  const [on, set] = usePushWhenDone();
  return (
    <label className="drain-check push-when-done">
      <input type="checkbox" checked={on} onChange={(e) => set(e.target.checked)} />
      Push {what} when done
    </label>
  );
}
