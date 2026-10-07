import type { MiddlewareHandler } from "hono";

const LOOPBACK_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/;
const LOOPBACK_ORIGIN = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/;

/**
 * Binding to 127.0.0.1 is not enough on its own: any web page the owner visits can still send
 * requests to it. This API starts agents, so:
 * - the Host header must be loopback (blocks DNS rebinding);
 * - writes must come from a loopback Origin, when the browser sends one;
 * - writes must be JSON, which a cross-site form cannot send without a CORS preflight we never answer.
 */
export function requestGuard(): MiddlewareHandler {
  return async (c, next) => {
    // Every real HTTP request carries Host; in-process test requests only have the URL.
    const host = c.req.header("host") ?? new URL(c.req.url).host;
    if (!LOOPBACK_HOST.test(host)) return c.json({ errors: [`refused: Host "${host}" is not this machine`] }, 403);
    if (c.req.method !== "GET" && c.req.method !== "HEAD") {
      const origin = c.req.header("origin");
      if (origin !== undefined && !LOOPBACK_ORIGIN.test(origin)) {
        return c.json({ errors: [`refused: request from ${origin}`] }, 403);
      }
      if (!(c.req.header("content-type") ?? "").startsWith("application/json")) {
        return c.json({ errors: ["refused: send application/json"] }, 415);
      }
    }
    await next();
  };
}
