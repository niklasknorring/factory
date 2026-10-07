import { useEffect, useRef, useState } from "react";
import type { FactoryEvent } from "../../src/server/events.ts";

export type LiveState = "connecting" | "live" | "paused";

/**
 * Subscribe to the server's event stream. `onEvent` also gets a synthetic "resync" after a
 * reconnect, since events sent while the stream was down are lost.
 */
export function useLive(
  onEvent: (e: FactoryEvent | { type: "resync" }) => void,
): LiveState {
  const [state, setState] = useState<LiveState>("connecting");
  const handler = useRef(onEvent);
  handler.current = onEvent;

  useEffect(() => {
    let es: EventSource | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let wasPaused = false;
    let delay = 1000;
    const connect = () => {
      es = new EventSource("/api/events");
      es.addEventListener("hello", () => {
        setState("live");
        delay = 1000;
        if (wasPaused) handler.current({ type: "resync" });
        wasPaused = false;
      });
      es.addEventListener("factory", (m) =>
        handler.current(JSON.parse((m as MessageEvent).data) as FactoryEvent),
      );
      es.onerror = () => {
        wasPaused = true;
        setState("paused");
        // EventSource retries a dropped connection by itself, but gives up for good on an error
        // response, which is what the dev proxy sends while the server restarts. Reconnect then.
        if (es?.readyState === EventSource.CLOSED) {
          clearTimeout(retry);
          retry = setTimeout(connect, delay);
          delay = Math.min(delay * 2, 10_000);
        }
      };
    };
    connect();
    return () => {
      clearTimeout(retry);
      es?.close();
    };
  }, []);

  return state;
}
