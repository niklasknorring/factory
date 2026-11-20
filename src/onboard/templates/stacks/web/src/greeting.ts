/** Logic lives in plain modules like this one, so `npm test` covers it without a browser. */
export function greeting(name: string): string {
  return `Welcome to ${name}.`;
}
