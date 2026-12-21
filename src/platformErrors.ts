/**
 * Errors where the Workers runtime dropped the run from under us, rather than
 * anything our code or the upstream sites did: the Workflows engine's Durable
 * Object was replaced mid-run (a Cloudflare rollout or host move), or an
 * internal RPC lost its connection. Cloudflare marks these `retryable`, and
 * the next cron tick 20 minutes later starts a fresh instance.
 *
 * They are not worth a Sentry issue or a #diagnostics post on their own. If
 * they keep happening the scrape goes stale, and the staleness alert in
 * health.ts reports that.
 */
export function isPlatformInterruption(err: unknown): boolean {
  if (typeof err !== "object" || err === null) {
    return false;
  }
  const flags = err as { retryable?: unknown; durableObjectReset?: unknown };
  if (flags.retryable === true || flags.durableObjectReset === true) {
    return true;
  }
  const message = err instanceof Error ? err.message : "";
  return PLATFORM_MESSAGES.some((re) => re.test(message));
}

// For errors that arrive without the flags, e.g. re-wrapped by a library.
const PLATFORM_MESSAGES = [
  /Durable Object instance is no longer active/i,
  /Durable Object reset because its code was updated/i,
  /Network connection lost/i,
];
