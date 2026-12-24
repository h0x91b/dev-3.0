import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { currentWindows, isReadingFresh, spentUntil, usageWindowsFromEvent, usageWindowsFromHeaders } from "../../../shared/harness-usage";
import { USAGE_LIMITS_EVENT } from "../protocol";
import { UsageMeter } from "../usage-meter";
import { _resetUsageReadings, forgetUsageReadings, harnessAccountRefusedUntil, isHarnessAccountRefused, noteHarnessAccountRefused, readUsageReadings, REFUSED_MS, usageSink } from "../usage-readings";

const HOUR = 3_600_000;

describe("limits read off a reply", () => {
	it("reads Claude's subscription windows, as fractions", () => {
		expect(usageWindowsFromHeaders("anthropic", { "Anthropic-Ratelimit-Unified-5h-Utilization": "0.5", "anthropic-ratelimit-unified-5h-reset": "1900000000", "anthropic-ratelimit-unified-7d-utilization": "1.02" })).toEqual([
			{ id: "five_hour", usedPercent: 50, resetsAt: 1_900_000_000_000, windowMinutes: 300 },
			{ id: "seven_day", usedPercent: 102, resetsAt: null, windowMinutes: 10_080 },
		]);
	});

	it("reads Codex's windows and leaves out one its plan does not have", () => {
		const headers = { "x-codex-primary-used-percent": "42", "x-codex-primary-window-minutes": "300", "x-codex-primary-reset-at": "1900000000", "x-codex-secondary-used-percent": "0", "x-codex-secondary-window-minutes": "0" };
		expect(usageWindowsFromHeaders("openai-codex", headers)).toEqual([{ id: "primary", usedPercent: 42, resetsAt: 1_900_000_000_000, windowMinutes: 300 }]);
	});

	it("takes nothing it does not know: another provider, an unreadable number, no header", () => {
		expect(usageWindowsFromHeaders("openrouter", { "anthropic-ratelimit-unified-5h-utilization": "0.5" })).toEqual([]);
		expect(usageWindowsFromHeaders("anthropic", { "anthropic-ratelimit-unified-5h-utilization": "soon" })).toEqual([]);
		expect(usageWindowsFromHeaders("anthropic", {})).toEqual([]);
	});

	it("reads Codex's stream event, but not one about a single model's limit", () => {
		const event = { type: "codex.rate_limits", rate_limits: { primary: { used_percent: 7, window_minutes: 300, reset_at: 1_900_000_000 }, secondary: null } };
		expect(usageWindowsFromEvent(event)).toEqual([{ id: "primary", usedPercent: 7, resetsAt: 1_900_000_000_000, windowMinutes: 300 }]);
		expect(usageWindowsFromEvent({ ...event, metered_limit_name: "codex_other" })).toEqual([]);
		expect(usageWindowsFromEvent({ type: "response.created" })).toEqual([]);
	});
});

describe("how long a reading speaks for its account", () => {
	const reading = (usedPercent: number, resetsAt: number | null) => ({ capturedAt: 0, windows: [{ id: "five_hour", usedPercent, resetsAt, windowMinutes: 300 }] });

	it("is fresh for five hours, and not past its only window's reset", () => {
		expect(isReadingFresh(reading(10, null), 5 * HOUR - 1)).toBe(true);
		expect(isReadingFresh(reading(10, null), 5 * HOUR)).toBe(false);
		expect(isReadingFresh(reading(10, HOUR), HOUR)).toBe(false);
	});

	it("says nothing about a window that has reset since", () => {
		expect(currentWindows(reading(90, HOUR), HOUR)).toEqual([]);
	});

	it("knows a spent window until its reset, at any age", () => {
		expect(spentUntil(reading(100, 48 * HOUR), 47 * HOUR)).toBe(48 * HOUR);
		expect(spentUntil(reading(100, 48 * HOUR), 48 * HOUR)).toBeNull();
		expect(spentUntil(reading(99, 48 * HOUR), HOUR)).toBeNull();
	});
});

describe("one model call's report", () => {
	const meter = () => {
		const events: unknown[] = [];
		return { events, meter: new UsageMeter((event) => events.push(event)) };
	};
	const headers = { "anthropic-ratelimit-unified-5h-utilization": "0.5", authorization: "secret", "request-id": "req_1" };

	it("carries the numbers and nothing else of the response", () => {
		const { events, meter: usage } = meter();
		usage.response("anthropic", headers);
		usage.ended({ provider: "anthropic", stopReason: "stop" });
		expect(events).toEqual([{ type: USAGE_LIMITS_EVENT, provider: "anthropic", windows: [{ id: "five_hour", usedPercent: 50, resetsAt: null, windowMinutes: 300 }], answered: true }]);
	});

	it("tells a spent subscription from a passing rate limit", () => {
		const { events, meter: usage } = meter();
		usage.response("anthropic", { ...headers, "anthropic-ratelimit-unified-status": "rejected", "anthropic-ratelimit-unified-reset": "1900000000" });
		usage.ended({ provider: "anthropic", stopReason: "error", errorMessage: "429" });
		usage.ended({ provider: "openai-codex", stopReason: "error", errorMessage: "You have hit your ChatGPT usage limit." });
		usage.ended({ provider: "openai-codex", stopReason: "error", errorMessage: "429 slow down" });
		expect(events).toMatchObject([{ refused: true, refusedUntil: 1_900_000_000_000 }, { refused: true, refusedUntil: null }]);
	});
});

describe("the readings kept per account", () => {
	let root: string;
	const deps = { tracking: () => true, changed: vi.fn() };
	const event = (over: object = {}) => ({ type: USAGE_LIMITS_EVENT, provider: "anthropic", windows: [{ id: "five_hour", usedPercent: 50, resetsAt: null, windowMinutes: 300 }], ...over });
	const signIn = (auth: object) => writeFileSync(join(root, "a", "auth.json"), JSON.stringify(auth));

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "dev3-usage-"));
		mkdirSync(join(root, "a"));
		writeFileSync(join(root, "accounts.json"), JSON.stringify({ version: 1, defaultId: "a", accounts: [{ id: "a", label: "A", createdAt: 1 }] }));
		signIn({ anthropic: { type: "oauth", access: "t" }, openai: { type: "api_key", key: "k" } });
		_resetUsageReadings();
		deps.changed.mockClear();
	});
	afterEach(() => rmSync(root, { recursive: true, force: true }));

	it("keeps a subscription's numbers in the account's own folder", () => {
		usageSink("a", { ...deps, root })(event({ extra: "ignored" }));
		expect(readUsageReadings("a", root)).toEqual({ anthropic: { capturedAt: expect.any(Number), windows: event().windows } });
		expect(readFileSync(join(root, "a", "dev3-limits.json"), "utf8")).not.toContain("ignored");
		expect(deps.changed).toHaveBeenCalledOnce();
	});

	it("keeps each provider's numbers apart, Claude's where the usage panel reads them", () => {
		signIn({ anthropic: { type: "oauth", access: "t" }, "openai-codex": { type: "oauth", access: "t" } });
		const sink = usageSink("a", { ...deps, root });
		sink(event());
		sink(event({ provider: "openai-codex", windows: [{ id: "primary", usedPercent: 7, resetsAt: null, windowMinutes: 300 }] }));
		const stored = JSON.parse(readFileSync(join(root, "a", "dev3-limits.json"), "utf8"));
		expect(stored).toEqual({ capturedAt: expect.any(Number), windows: event().windows, others: { "openai-codex": { capturedAt: expect.any(Number), windows: [{ id: "primary", usedPercent: 7, resetsAt: null, windowMinutes: 300 }] } } });
		expect(Object.keys(readUsageReadings("a", root)).sort()).toEqual(["anthropic", "openai-codex"]);
	});

	it("keeps an open window the next reply did not name, and its age", () => {
		const reset = Date.now() + 48 * HOUR;
		const week = { id: "seven_day", usedPercent: 100, resetsAt: reset, windowMinutes: 10_080 };
		writeFileSync(join(root, "a", "dev3-limits.json"), JSON.stringify({ capturedAt: 5, windows: [week] }));
		usageSink("a", { ...deps, root })(event());
		const { anthropic } = readUsageReadings("a", root);
		expect(anthropic).toEqual({ capturedAt: 5, windows: [{ ...event().windows[0], measuredAt: expect.any(Number) }, { ...week, measuredAt: 5 }] });
		// The spent week still keeps the account out, while the five-hour figure is fresh.
		expect(spentUntil(anthropic, Date.now())).toBe(reset);
		expect(isReadingFresh(anthropic, Date.now())).toBe(true);
	});

	it("keeps nothing for an API key, a provider not signed in, or an unknown account", () => {
		usageSink("a", { ...deps, root })(event({ provider: "openai" }));
		usageSink("a", { ...deps, root })(event({ provider: "xai" }));
		usageSink("gone", { ...deps, root })(event());
		expect(readUsageReadings("a", root)).toEqual({});
		expect(deps.changed).not.toHaveBeenCalled();
	});

	it("stores no usage while the user has limit tracking off", () => {
		usageSink("a", { ...deps, root, tracking: () => false })(event());
		expect(readUsageReadings("a", root)).toEqual({});
	});

	it("drops what it read when the sign-ins change, and ignores a turn still on the old ones", () => {
		const old = usageSink("a", { ...deps, root });
		old(event({ refused: true, refusedUntil: null }));
		forgetUsageReadings("a", root);
		old(event());
		expect(readUsageReadings("a", root)).toEqual({});
		expect(isHarnessAccountRefused("a", "anthropic")).toBe(false);
	});

	it("reads a broken file as no reading", () => {
		writeFileSync(join(root, "a", "dev3-limits.json"), "{ not json");
		expect(readUsageReadings("a", root)).toEqual({});
	});

	it("keeps a refused account out until its reset, 15 minutes when none was named, or its next answer", () => {
		noteHarnessAccountRefused("a", "anthropic", null, 1_000);
		expect(harnessAccountRefusedUntil("a", "anthropic", 1_000)).toBe(1_000 + REFUSED_MS);
		noteHarnessAccountRefused("a", "anthropic", 9_000, 1_000);
		expect(harnessAccountRefusedUntil("a", "anthropic", 8_999)).toBe(9_000);
		expect(harnessAccountRefusedUntil("a", "anthropic", 9_000)).toBeNull();
		noteHarnessAccountRefused("a", "anthropic", Date.now() + HOUR);
		usageSink("a", { ...deps, root })(event({ windows: [], answered: true }));
		expect(isHarnessAccountRefused("a", "anthropic")).toBe(false);
	});
});
