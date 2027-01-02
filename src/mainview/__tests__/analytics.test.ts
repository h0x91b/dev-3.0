import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("../rpc", () => ({
	isElectrobun: true,
	api: {
		request: {
			takeWorkEvents: vi.fn().mockResolvedValue([]),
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

// Stub fetch
globalThis.fetch = vi.fn().mockResolvedValue(undefined) as unknown as typeof fetch;

import { api } from "../rpc";
import { initAnalytics, destroyAnalytics, trackEvent, trackPageView, trackDiffView, analyticsLocationForRoute } from "../analytics";
import { setRuntimeTelemetryOptOut, _resetTelemetryRuntimeStateForTests } from "../telemetry";

const identity = { clientId: "desktop-id", firstRun: false };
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

	it("keeps an existing desktop id and never replays a first run after an upgrade", () => {
		store["dev3-ga-client-id"] = identity.clientId;
		store["dev3-ga-last-version"] = "0.9.0";
		initAnalytics("1.0.0", identity);
		const [hit] = gaHits(fetchMock);
		expect(hit.client_id).toBe(identity.clientId);
		expect(hit.events.map((e: { name: string }) => e.name)).toEqual(["dev3_update", "dev3_session"]);
		expect(hit.events[1].params.visit_type).toBe("returning");
	});

	it("counts a fresh install once, not again on reload, and starts a return session after a gap", () => {
		initAnalytics("1.0.0", { ...identity, firstRun: true });
		destroyAnalytics();
		initAnalytics("1.0.0", identity);
		destroyAnalytics();
		store["dev3-ga-session-ts"] = String(Date.now() - 31 * 60_000);
		initAnalytics("1.0.0", identity);
		const events = gaHits(fetchMock).flatMap((hit) => hit.events);
		expect(events.map((e) => [e.name, e.params.visit_type])).toEqual([
			["dev3_first_run", undefined], ["dev3_session", "new"], ["dev3_session", "returning"],
		]);
		expect(events.every((e) => e.params.page_location === "https://dev3.local/app/dashboard")).toBe(true);
	});

	it("never requests the public IP from a third-party lookup service", async () => {
		initAnalytics("1.0.0", identity);
		await flushMicrotasks();
		trackEvent("ping");

		const hosts = fetchMock.mock.calls.map((c) => String(c[0]));
		expect(hosts.every((url) => url.startsWith("https://www.google-analytics.com/"))).toBe(true);
	});

	it("sends queued starts but drops a claim in flight when consent changes", async () => {
		const launch = { name: "agent_launched", params: { agent_name: "builtin-dev3", permission_mode: "default", launch_source: "agent" } } as const;
		const take = vi.mocked(api.request.takeWorkEvents).mockResolvedValueOnce([launch]);
		initAnalytics("1.0.0", identity);
		window.dispatchEvent(new CustomEvent("rpc:globalSettingsUpdated", { detail: { defaultLaunchAgentId: "builtin-dev3", defaultAgentId: "SECRET" } }));
		await flushMicrotasks();
		expect(gaHits(fetchMock).pop().user_properties.default_agent.value).toBe("builtin-dev3");
		take.mockResolvedValueOnce([launch]);
		window.dispatchEvent(new Event("rpc:workEventsAvailable"));
		setRuntimeTelemetryOptOut(true);
		try {
			await flushMicrotasks();
			const events = gaHits(fetchMock).flatMap(hit => hit.events).filter(event => event.name === "agent_launched");
			expect(events).toEqual([{ name: "agent_launched", params: expect.objectContaining(launch.params) }]);
		} finally {
			_resetTelemetryRuntimeStateForTests();
		}
	});

	it("sends no ip_override field to GA", async () => {
		initAnalytics("1.0.0", identity);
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
			initAnalytics("1.0.0", identity);
			await flushMicrotasks();
		} finally {
			_resetTelemetryRuntimeStateForTests();
		}

		expect(store["dev3-ga-ip"]).toBeUndefined();
		expect(store["dev3-ga-ip-ts"]).toBeUndefined();
		expect(fetchMock).not.toHaveBeenCalled();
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
		initAnalytics("1.0.0", identity);
		fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
		fetchMock.mockClear();
	});

	afterEach(() => {
		destroyAnalytics();
	});

	it("emits a page_view whose location holds no identifier at all", () => {
		trackPageView({ screen: "task", projectId: "p1", taskId: "hash-xyz" });
		trackEvent("task_created", { page_location: "https://secret.invalid/t9" });
		const [hit, custom] = gaHits(fetchMock);
		expect(custom.events[0].params.page_location).toBe("https://dev3.local/app/project/task");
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
		initAnalytics("1.0.0", identity);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("drops every explicit track call", () => {
		initAnalytics("1.0.0", identity);
		trackEvent("ping");
		trackPageView({ screen: "dashboard" });
		trackDiffView();
		window.dispatchEvent(new Event("rpc:workEventsAvailable"));
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it.each([" Off ", "false", "0"])(
		"treats %j as off",
		(value) => {
			vi.stubEnv("VITE_TELEMETRY", value);
			initAnalytics("1.0.0", identity);
			expect(fetchMock).not.toHaveBeenCalled();
		},
	);
});
