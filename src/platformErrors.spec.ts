import { describe, expect, it } from "vitest";
import { isPlatformInterruption } from "./platformErrors";

describe("isPlatformInterruption", () => {
  it("matches the Workflows engine being replaced mid-run", () => {
    expect(
      isPlatformInterruption(
        new Error(
          "Connection closed: this Durable Object instance is no longer active. Reconnect or retry the request.",
        ),
      ),
    ).toBe(true);
  });

  it("matches errors the runtime flags as retryable", () => {
    expect(
      isPlatformInterruption(
        Object.assign(new Error("anything"), { retryable: true }),
      ),
    ).toBe(true);
    expect(
      isPlatformInterruption(
        Object.assign(new Error("anything"), { durableObjectReset: true }),
      ),
    ).toBe(true);
  });

  it("leaves our own failures alone", () => {
    expect(
      isPlatformInterruption(new Error("Unrecognized rule: Cycle Track")),
    ).toBe(false);
    expect(
      isPlatformInterruption(
        Object.assign(new Error("D1_ERROR"), { retryable: false }),
      ),
    ).toBe(false);
    expect(isPlatformInterruption("string")).toBe(false);
    expect(isPlatformInterruption(null)).toBe(false);
  });
});
