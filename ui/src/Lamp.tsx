import type { Tone } from "./api.ts";

/** A signal lamp. Colour is never the only carrier: callers always put text beside it. */
export function Lamp({ tone }: { tone: Tone | "running" }) {
  return <span className={`lamp lamp-${tone}`} aria-hidden="true" />;
}
