import * as React from "react";
import type { vi as Vi } from "vitest";

const INTERNALS = "__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE";
const WRAPPED = Symbol.for("dev3.finerSharedClock");

/**
 * React's development build captures an Error stack for each of the first 10,000 elements a second,
 * a tenth of the renderer suites' instructions. Past that count it uses one shared stack, so report the count
 * as passed. Only the owner frames of React's warnings are lost.
 */
export function skipOwnerStacks(): void {
	const internals = (React as unknown as Record<string, Record<string, unknown> | undefined>)[INTERNALS];
	if (typeof internals?.recentlyCreatedOwnerStacks !== "number") return;
	Object.defineProperty(internals, "recentlyCreatedOwnerStacks", { get: () => Infinity, set: () => {}, configurable: true });
}

/**
 * `shouldAdvanceTime` moves fake time with the real clock in 20 ms steps, so each `setTimeout(0)`
 * inside a click waits up to 20 ms. Steps of 1 ms keep the same rate without that wait.
 */
export function stepSharedClockFinely(vi: typeof Vi): void {
	const original = vi.useFakeTimers as typeof vi.useFakeTimers & { [WRAPPED]?: true };
	if (original[WRAPPED]) return;
	const wrapped = ((config) => original.call(vi, config?.shouldAdvanceTime ? { advanceTimeDelta: 1, ...config } : config)) as typeof original;
	wrapped[WRAPPED] = true;
	vi.useFakeTimers = wrapped;
}
