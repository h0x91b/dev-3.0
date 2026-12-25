/**
 * Renderer half of the flag loop (seq 1470). What must hold: every renderer pushes
 * what it evaluated (a browser that stayed silent left the host on shipped defaults
 * and made Refresh a dead button), the identity reported to the host is the one
 * PostHog evaluates against, and a manual refresh reports whether an answer
 * actually arrived.
 *
 * The registry is empty today (seq 1575), so the push carries no keys and the
 * poller does not start at all — polling every install every five minutes to
 * learn nothing was pure cost. The identity half is unaffected and still runs.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { ph, rpc, env } = vi.hoisted(() => ({
	ph: {
		flags: {} as Record<string, boolean | undefined>,
		listeners: [] as Array<() => void>,
		distinctId: "renderer-id",
		reloadCalls: 0,
	},
	rpc: { pushed: [] as Array<Record<string, boolean>> },
	env: { isElectrobun: true },
}));

vi.mock("../posthog", () => ({
	default: {
		getFeatureFlag: (key: string) => ph.flags[key],
		get_distinct_id: () => ph.distinctId,
		onFeatureFlags: (cb: () => void) => {
			ph.listeners.push(cb);
			return () => {
				ph.listeners = ph.listeners.filter((l) => l !== cb);
			};
		},
		reloadFeatureFlags: () => {
			ph.reloadCalls += 1;
		},
	},
}));

vi.mock("../rpc", () => ({
	api: {
		request: {
			setFeatureFlags: vi.fn(({ flags }: { flags: Record<string, boolean> }) => {
				rpc.pushed.push(flags);
				return Promise.resolve();
			}),
			resolveAnalyticsDistinctId: vi.fn(() => Promise.resolve({ distinctId: "host-id" })),
		},
	},
	get isElectrobun() {
		return env.isElectrobun;
	},
}));

import { api } from "../rpc";
import { initFeatureFlags, refreshFeatureFlagsNow } from "../feature-flags";

beforeEach(() => {
	ph.flags = {};
	ph.listeners = [];
	ph.distinctId = "renderer-id";
	ph.reloadCalls = 0;
	rpc.pushed = [];
	env.isElectrobun = true;
	vi.clearAllMocks();
});

afterEach(() => {
	vi.useRealTimers();
});

describe("renderer feature flags", () => {
	it("reports without claiming identity from a browser, which may have an id of its own", () => {
		env.isElectrobun = false;
		initFeatureFlags();
		expect(api.request.resolveAnalyticsDistinctId).toHaveBeenCalledWith({
			seed: "renderer-id",
			authoritative: false,
		});
	});

	it("resolves false when PostHog never answers, instead of looking successful", async () => {
		vi.useFakeTimers();
		const pending = refreshFeatureFlagsNow();
		await vi.advanceTimersByTimeAsync(30_000);
		await expect(pending).resolves.toBe(false);
	});
});
