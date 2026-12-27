import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Polyfill PromiseRejectionEvent for happy-dom (not natively available)
if (typeof globalThis.PromiseRejectionEvent === "undefined") {
	(globalThis as any).PromiseRejectionEvent = class PromiseRejectionEvent extends Event {
		reason: unknown;
		promise: Promise<unknown>;
		constructor(type: string, init: { reason: unknown; promise: Promise<unknown> }) {
			super(type, { cancelable: true });
			this.reason = init.reason;
			this.promise = init.promise;
		}
	};
}

vi.mock("../rpc", () => ({
	api: {
		request: {
			logRendererError: vi.fn().mockResolvedValue(undefined),
		},
	},
}));

// Stub localStorage
const store: Record<string, string> = {};
Object.defineProperty(globalThis, "localStorage", {
	value: {
		getItem: (key: string) => store[key] ?? null,
		setItem: (key: string, value: string) => { store[key] = value; },
		removeItem: (key: string) => { delete store[key]; },
	},
	writable: true,
});

// Stub navigator
Object.defineProperty(globalThis, "navigator", {
	value: { userAgent: "test", language: "en", platform: "test" },
	writable: true,
});

// Stub screen
Object.defineProperty(globalThis, "screen", {
	value: { width: 1920, height: 1080 },
	writable: true,
});

// Stub crypto
Object.defineProperty(globalThis, "crypto", {
	value: { randomUUID: () => "test-uuid-1234" },
	writable: true,
});

// Stub fetch
globalThis.fetch = vi.fn().mockResolvedValue(undefined) as unknown as typeof fetch;

import { initAnalytics, destroyAnalytics, trackAgentLaunched, trackEvent, trackPageView, trackDiffView, analyticsLocationForRoute } from "../analytics";
import { setRuntimeTelemetryOptOut, _resetTelemetryRuntimeStateForTests } from "../telemetry";

const flushMicrotasks = () => new Promise((r) => setTimeout(r, 0));

/** Parsed bodies of every GA4 hit (the mp/collect POSTs), oldest first. */
function gaHits(fetchMock: ReturnType<typeof vi.fn>) {
	return fetchMock.mock.calls
		.filter((c) => typeof c[0] === "string" && c[0].includes("mp/collect"))
		.map((c) => JSON.parse((c[1] as { body: string }).body));
}

describe("what never leaves the machine", () => {
	let fetchMock: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		vi.useRealTimers();
		for (const key of Object.keys(store)) delete store[key];
		destroyAnalytics();
		fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
		fetchMock.mockReset();
		fetchMock.mockResolvedValue(undefined);
	});

	afterEach(() => {
		destroyAnalytics();
		fetchMock.mockReset();
		fetchMock.mockResolvedValue(undefined);
	});

	it("never requests the public IP from a third-party lookup service", async () => {
		initAnalytics("1.0.0");
		await flushMicrotasks();
		trackEvent("ping");

		const hosts = fetchMock.mock.calls.map((c) => String(c[0]));
		expect(hosts.every((url) => url.startsWith("https://www.google-analytics.com/"))).toBe(true);
	});

	it("sends an agent as its built-in id or `custom`, never by a name the user typed", () => {
		initAnalytics("1.0.0");
		fetchMock.mockClear();
		const agent = (id: string) => ({ id, name: "SECRET project bot", baseCommand: "x", configurations: [] });
		const agents = [agent("SECRET-id"), agent("builtin-claude")];
		for (const { id } of agents) trackAgentLaunched(agents, id, null);
		const bodies = gaHits(fetchMock);
		expect(bodies.map((body) => body.events[0].params.agent_name)).toEqual(["custom", "builtin-claude"]);
		expect(JSON.stringify(bodies)).not.toContain("SECRET");
	});

	it("sends no ip_override field to GA", async () => {
		initAnalytics("1.0.0");
		await flushMicrotasks();
		fetchMock.mockClear();

		trackEvent("ping");
		const raw = fetchMock.mock.calls[0][1].body as string;
		expect(JSON.parse(raw).ip_override).toBeUndefined();
		expect(raw).not.toContain("ip_override");
	});

	it("erases an IP a previous version cached, even with telemetry off", async () => {
		store["dev3-ga-ip"] = "203.0.113.7";
		store["dev3-ga-ip-ts"] = String(Date.now());
		setRuntimeTelemetryOptOut(true);

		try {
			initAnalytics("1.0.0");
			await flushMicrotasks();
		} finally {
			_resetTelemetryRuntimeStateForTests();
		}

		expect(store["dev3-ga-ip"]).toBeUndefined();
		expect(store["dev3-ga-ip-ts"]).toBeUndefined();
		expect(fetchMock).not.toHaveBeenCalled();
	});
});

describe("country without an IP", () => {
	let fetchMock: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		vi.useRealTimers();
		for (const key of Object.keys(store)) delete store[key];
		destroyAnalytics();
		fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
		fetchMock.mockReset();
		fetchMock.mockResolvedValue(undefined);
	});

	afterEach(() => destroyAnalytics());

	// The whole reason ip_override went away: no request, no third party, no IP.
	it("costs no network request and never mentions an IP", () => {
		initAnalytics("1.0.0");
		const hosts = fetchMock.mock.calls.map((c) => String(c[0]));
		expect(hosts.every((url) => url.startsWith("https://www.google-analytics.com/"))).toBe(true);
		expect(fetchMock.mock.calls[0][1].body as string).not.toContain("ip_override");
	});
});

describe("analyticsLocationForRoute", () => {
	// The path names the SCREEN. An id in it mints one Page-path row per project
	// and per task, which is exactly what the dimension must not become.
	it("carries no project id and no task id", () => {
		expect(analyticsLocationForRoute({ screen: "project", projectId: "p1" }).path).toBe("/app/project/kanban");
		expect(analyticsLocationForRoute({ screen: "task", projectId: "p1", taskId: "t9" }).path).toBe("/app/project/task");
		expect(analyticsLocationForRoute({ screen: "project-settings", projectId: "p1" }).path).toBe("/app/project/settings");
		expect(analyticsLocationForRoute({ screen: "project-terminal", projectId: "p1" }).path).toBe("/app/project/terminal");
	});
});

describe("trackPageView / trackDiffView", () => {
	let fetchMock: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		vi.useRealTimers();
		for (const key of Object.keys(store)) delete store[key];
		destroyAnalytics();
		initAnalytics("1.0.0");
		fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
		fetchMock.mockClear();
	});

	afterEach(() => {
		destroyAnalytics();
	});

	it("emits a page_view whose location holds no identifier at all", () => {
		trackPageView({ screen: "task", projectId: "p1", taskId: "hash-xyz" });
		const hit = gaHits(fetchMock)[0];
		expect(hit.events[0].name).toBe("page_view");
		expect(hit.events[0].params.page_location).toBe("https://dev3.local/app/project/task");
		expect(hit.events[0].params.page_title).toBe("Task");
	});

	it("sends nothing for the traffic screen once telemetry is opted out", () => {
		setRuntimeTelemetryOptOut(true);
		try {
			trackPageView({ screen: "agent-traffic", scopeProjectId: "proj-secret" });
			expect(gaHits(fetchMock)).toHaveLength(0);
		} finally {
			setRuntimeTelemetryOptOut(false);
		}
	});
});

describe("VITE_TELEMETRY=off", () => {
	let fetchMock: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		vi.stubEnv("VITE_TELEMETRY", "off");
		vi.useFakeTimers();
		for (const key of Object.keys(store)) delete store[key];
		destroyAnalytics();
		fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
		fetchMock.mockClear();
	});

	afterEach(() => {
		destroyAnalytics();
		vi.useRealTimers();
		vi.unstubAllEnvs();
	});

	it("makes no request at all on init — neither the GA hit nor the public-IP lookup", () => {
		initAnalytics("1.0.0");
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("drops every explicit track call", () => {
		initAnalytics("1.0.0");
		trackEvent("ping");
		trackPageView({ screen: "dashboard" });
		trackDiffView();
		trackAgentLaunched([], null, null);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it.each([" Off ", "false", "0"])(
		"treats %j as off",
		(value) => {
			vi.stubEnv("VITE_TELEMETRY", value);
			initAnalytics("1.0.0");
			expect(fetchMock).not.toHaveBeenCalled();
		},
	);
});
