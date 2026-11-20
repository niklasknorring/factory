import { greeting } from "./greeting.ts";

/** A placeholder screen; the issue backlog says what replaces it. */
export function App() {
  return (
    <main>
      <h1>{greeting("{{name}}")}</h1>
    </main>
  );
}
