import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const DAY_MS = 24 * 60 * 60_000;
let dir: string;
let now: number;
let fetchMock: ReturnType<typeof vi.fn>;

function feed(input = 3, output = 12) {
	return {
		openai: { models: { "gpt-6.1-sol": { cost: { input, output, cache_read: 0.15, cache_write: 4 } } } },
		anthropic: { models: { "claude-new": { cost: { input: 4, output: 20, cache_read: 0.4, cache_write: 5 } } } },
		google: { models: { "gemini-test": { cost: { input: 1.5, output: 6, cache_read: 0.15 } } } },
		openrouter: { models: { "openai/gpt-6.1-sol": { cost: { input: 7, output: 21, cache_read: 0.7 } } } },
	};
}

function reply(value: unknown): Response {
	return new Response(JSON.stringify(value));
}

async function immediateResolver() {
	return (await import("../agent-pricing-refresh")).getPricingResolver();
}

async function resolver(input = 3, model = "gpt-6.1-sol") {
	await immediateResolver();
	await vi.waitFor(async () => expect((await immediateResolver())(model)?.input).toBe(input));
	return immediateResolver();
}

beforeEach(() => {
	vi.resetModules();
	dir = mkdtempSync(join(tmpdir(), "dev3-pricing-"));
	vi.stubEnv("DEV3_HOME", dir);
	vi.stubEnv("DEV3_TELEMETRY", "on");
	vi.stubEnv("DO_NOT_TRACK", "0");
	now = Date.parse("2026-10-25T12:00:00Z");
	vi.spyOn(Date, "now").mockImplementation(() => now);
	fetchMock = vi.fn().mockResolvedValue(reply(feed()));
	vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	rmSync(dir, { recursive: true, force: true });
});

describe("daily agent pricing refresh", () => {
	it.each(["DEV3_TELEMETRY", "DO_NOT_TRACK"])("does not fetch when %s opts out", async (name) => {
		vi.stubEnv(name, name === "DO_NOT_TRACK" ? "1" : "off");
		expect((await immediateResolver())("gpt-6.1-sol")?.input).toBe(2);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("reads the saved opt-out on every refresh attempt and keeps cached rates available", async () => {
		writeFileSync(join(dir, "settings.json"), JSON.stringify({ telemetryDisabled: true }));
		expect((await immediateResolver())("gpt-6.1-sol")?.input).toBe(2);
		expect(fetchMock).not.toHaveBeenCalled();
		writeFileSync(join(dir, "settings.json"), JSON.stringify({ telemetryDisabled: false }));
		expect((await resolver())("gpt-6.1-sol")?.input).toBe(3);
		writeFileSync(join(dir, "settings.json"), JSON.stringify({ telemetryDisabled: true }));
		now += DAY_MS;
		expect((await immediateResolver())("gpt-6.1-sol")?.input).toBe(3);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("retains the last good rates across restarts and a later offline refresh", async () => {
		await resolver();
		vi.resetModules();
		fetchMock.mockRejectedValue(new Error("offline"));
		const cached = await resolver();
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(cached("gpt-6.1-sol")?.input).toBe(3);
		now += DAY_MS;
		expect((await resolver())("gpt-6.1-sol")?.input).toBe(3);
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it("fetches only the fixed complete feed without model ids or local identifiers", async () => {
		const rate = await resolver();
		rate("private-model-name");
		rate("account-secret/my-route");
		const [url, options] = fetchMock.mock.calls[0];
		expect(url).toBe("https://models.dev/api.json");
		expect(options).toEqual({ method: "GET", redirect: "error", credentials: "omit", referrerPolicy: "no-referrer", signal: expect.any(AbortSignal) });
		expect(options.body).toBeUndefined();
		expect(options.headers).toBeUndefined();
		expect(JSON.stringify(fetchMock.mock.calls)).not.toMatch(/private-model-name|account-secret|dev3-pricing-/);
	});
});

