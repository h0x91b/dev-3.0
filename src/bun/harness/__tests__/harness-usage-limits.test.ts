import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseUsageWindows, spentUntil, usageWindowsFromHeaders } from "../../../shared/harness-usage";
import { USAGE_LIMITS_EVENT } from "../protocol";
import { UsageMeter } from "../usage-meter";
import { _resetUsageReadings, _usageReadingsWritten, flushUsageReadingsNow, forgetUsageReadings, harnessAccountRefusedUntil, readUsageReadings, usageSink } from "../usage-readings";

const HOUR = 3_600_000;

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
});

describe("a full window", () => {
	const spent = (headers: Record<string, string>) => {
		const now = Date.now();
		const resetsAt = Math.ceil(now / 1000) + 3600;
		const windows = usageWindowsFromHeaders("anthropic", { "anthropic-ratelimit-unified-5h-utilization": "1", "anthropic-ratelimit-unified-5h-reset": String(resetsAt), ...headers });
		return spentUntil({ capturedAt: now, windows: parseUsageWindows(JSON.parse(JSON.stringify(windows))) }, now) !== null;
	};

	it("is not spent while the plan still serves, and is once replies are refused or paid as extra usage", () => {
		const status = "anthropic-ratelimit-unified-status";
		expect([{ [status]: "allowed_warning" }, { [status]: "rejected" }, { [status]: "allowed", "anthropic-ratelimit-unified-overage-in-use": "true" }, {}].map((headers) => spent(headers as Record<string, string>))).toEqual([false, true, true, true]);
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
	afterEach(() => vi.waitFor(() => rmSync(root, { recursive: true, force: true })));

	it("keeps each provider's numbers apart, Claude's where the usage panel reads them", async () => {
		signIn({ anthropic: { type: "oauth", access: "t" }, "openai-codex": { type: "oauth", access: "t" } });
		const sink = usageSink("a", { ...deps, root });
		sink(event());
		sink(event({ provider: "openai-codex", windows: [{ id: "primary", usedPercent: 7, resetsAt: null, windowMinutes: 300 }] }));
		await _usageReadingsWritten();
		const stored = JSON.parse(readFileSync(join(root, "a", "dev3-limits.json"), "utf8"));
		expect(stored).toEqual({ capturedAt: expect.any(Number), windows: event().windows, others: { "openai-codex": { capturedAt: expect.any(Number), windows: [{ id: "primary", usedPercent: 7, resetsAt: null, windowMinutes: 300 }] } } });
		expect(Object.keys(readUsageReadings("a", root)).sort()).toEqual(["anthropic", "openai-codex"]);
	});

	const file = () => join(root, "a", "dev3-limits.json");

	it("a quit leaves the last number in the file, also while an older one is on its way there", async () => {
		const sink = usageSink("a", { ...deps, root });
		sink(event());
		const last = [{ ...event().windows[0], usedPercent: 60 }];
		sink(event({ windows: last }));
		flushUsageReadingsNow();
		expect(JSON.parse(readFileSync(file(), "utf8")).windows).toEqual(last);
		await _usageReadingsWritten();
		expect(JSON.parse(readFileSync(file(), "utf8")).windows).toEqual(last);
	});

	it("a sign-in that changes during a write leaves nothing of the former one", async () => {
		usageSink("a", { ...deps, root })(event());
		const written = forgetUsageReadings("a", root);
		expect(readUsageReadings("a", root)).toEqual({});
		await written;
		expect(existsSync(file())).toBe(false);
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

	describe("replies that end out of order", () => {
		const NOW = Date.UTC(2026, 11, 24, 12);
		const until = NOW + 3 * HOUR;
		const window = (usedPercent: number, resetsAt = until) => [{ id: "five_hour", usedPercent, resetsAt, windowMinutes: 300 }];
		const refusal = (over: object = {}) => event({ windows: window(100), requestedAt: NOW - 500, refused: true, refusedUntil: until, at: NOW, ...over });
		const answer = (requestedAt: number | undefined, usedPercent = 98) => event({ windows: window(usedPercent), answered: true, requestedAt });
		const refusedUntil = (id = "a", provider = "anthropic") => harnessAccountRefusedUntil(id, provider);
		const used = (id = "a") => readUsageReadings(id, root).anthropic?.windows[0].usedPercent;
		const addAccount = (id: string) => {
			mkdirSync(join(root, id));
			writeFileSync(join(root, id, "auth.json"), JSON.stringify({ anthropic: { type: "oauth", access: id } }));
			const file = join(root, "accounts.json");
			const registry = JSON.parse(readFileSync(file, "utf8"));
			writeFileSync(file, JSON.stringify({ ...registry, accounts: [...registry.accounts, { id, label: "A", createdAt: 2 }] }));
		};

		beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: NOW + 1_000 }));
		afterEach(() => void vi.useRealTimers());

		it.each([
			["was sent before the refusal", NOW - 1_000],
			["does not say when it was sent", undefined],
		])("keep the refusal, and its spent window, over an answer that %s", (_what, requestedAt) => {
			const [slow, refused] = [usageSink("a", { ...deps, root }), usageSink("a", { ...deps, root })];
			refused(refusal());
			slow(answer(requestedAt));
			expect(refusedUntil()).toBe(until);
			expect(used()).toBe(100);
		});

		it("touch neither another account nor another provider of the same one", () => {
			addAccount("b");
			signIn({ anthropic: { type: "oauth", access: "t" }, "openai-codex": { type: "oauth", access: "t" } });
			for (const id of ["a", "b"]) usageSink(id, { ...deps, root })(refusal());
			usageSink("a", { ...deps, root })(refusal({ provider: "openai-codex", windows: [] }));
			usageSink("a", { ...deps, root })(answer(NOW + 1, 12));
			expect([refusedUntil("a"), refusedUntil("a", "openai-codex"), refusedUntil("b")]).toEqual([null, until, until]);
			expect([used("a"), used("b")]).toEqual([12, 100]);
		});
	});
});
