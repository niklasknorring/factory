import type { Tone } from "./api.ts";

/** A signal lamp. Colour is never the only carrier: callers always put text beside it. */
export function Lamp({ tone }: { tone: Tone | "running" }) {
  return <span className={`lamp lamp-${tone}`} aria-hidden="true" />;
}

/** A tower light for the whole factory: red stop, amber running, green ready. Text always sits beside it. */
export function StackLight({ lit }: { lit: "stop" | "running" | "ready" | "idle" }) {
  return (
    <span className="stack" data-lit={lit} aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
  );
}
