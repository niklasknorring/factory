import { useEffect, useRef, useState } from "react";
import type { FactoryEvent } from "../../src/server/events.ts";

export type LiveState = "connecting" | "live" | "paused";

/**
 * Subscribe to the server's event stream. `onEvent` also gets a synthetic "resync" after a
 * reconnect, since events sent while the stream was down are lost.
 */
export function useLive(onEvent: (e: FactoryEvent | { type: "resync" }) => void): LiveState {
  const [state, setState] = useState<LiveState>("connecting");
  const handler = useRef(onEvent);
  handler.current = onEvent;

  useEffect(() => {
    const es = new EventSource("/api/events");
    let wasPaused = false;
    es.addEventListener("hello", () => {
      setState("live");
      if (wasPaused) handler.current({ type: "resync" });
      wasPaused = false;
    });
    es.addEventListener("factory", (m) => handler.current(JSON.parse((m as MessageEvent).data) as FactoryEvent));
    // EventSource reconnects by itself; we only report it.
    es.onerror = () => {
      wasPaused = true;
      setState("paused");
    };
    return () => es.close();
  }, []);

  return state;
}
