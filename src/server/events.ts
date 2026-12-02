/** Everything the server tells open browsers. One stream, typed events; run events join later. */
export type FactoryEvent =
  | { type: "backlog-changed"; target: string }
  | { type: "targets-changed" }
  /** A run gained events or changed status; readers fetch events after their cursor. */
  | { type: "run-changed"; runId: string; target: string }
  /** A drain started, moved to its next issue, was asked to pause, or stopped. */
  | { type: "drain-changed"; target: string }
  /** A chat gained a message, streamed text, or finished a turn. */
  | { type: "chat-changed"; target: string; issue: string }
  /** A new-project job moved to its next step, streamed activity, or finished. */
  | { type: "bootstrap-changed"; id: string }
  /** A target's own app started, became reachable, stopped or crashed. */
  | { type: "app-changed"; target: string }
  /** A target's own app printed more lines; readers fetch the lines after their cursor. */
  | { type: "app-log"; target: string };

export class EventBus {
  #listeners = new Set<(e: FactoryEvent) => void>();

  subscribe(fn: (e: FactoryEvent) => void): () => void {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }

  publish(e: FactoryEvent): void {
    for (const fn of this.#listeners) fn(e);
  }
}

/** Trailing debounce: a burst of calls becomes one call `ms` after the last of them. */
export function coalesce(fn: () => void, ms: number): { (): void; cancel(): void } {
  let timer: NodeJS.Timeout | undefined;
  const call = () => {
    clearTimeout(timer);
    timer = setTimeout(fn, ms);
  };
  call.cancel = () => clearTimeout(timer);
  return call;
}
