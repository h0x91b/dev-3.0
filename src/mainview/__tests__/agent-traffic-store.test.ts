import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentMessageLogPage } from "../../shared/agent-message-log";
import { getTrafficState, loadTraffic, resetTrafficStore } from "../agent-traffic";
import { api } from "../rpc";

vi.mock("../rpc", () => ({ api: { request: { readAgentMessageLog: vi.fn() } } }));

const page = (oldestDay: string): AgentMessageLogPage => ({ rows: [], oldestDay, retentionDays: 30, hasMore: false });

afterEach(() => {
	resetTrafficStore();
	vi.restoreAllMocks();
	vi.clearAllMocks();
	vi.useRealTimers();
});

describe("traffic store", () => {
	it("keeps the newer response when an older read finishes last", async () => {
		let finishOld!: (value: AgentMessageLogPage) => void;
		vi.spyOn(api.request, "readAgentMessageLog")
			.mockImplementationOnce(() => new Promise((resolve) => { finishOld = resolve; }))
			.mockResolvedValueOnce(page("2026-09-05"));
		const old = loadTraffic("p");
		await loadTraffic("p");
		finishOld(page("2026-08-01"));
		await old;
		expect(getTrafficState("p").oldestDay).toBe("2026-09-05");
	});

	it("reports transport failure while keeping the last readable page", async () => {
		vi.spyOn(api.request, "readAgentMessageLog").mockResolvedValueOnce(page("2026-09-05")).mockRejectedValueOnce(new Error("offline"));
		await loadTraffic("p");
		await loadTraffic("p");
		expect(getTrafficState("p")).toMatchObject({ oldestDay: "2026-09-05", error: true, loading: false });
	});

	it("preserves earliest firstContacts across page eviction and expansion", async () => {
		const t1 = Date.parse("2026-09-01T10:00:00.000Z");
		const t2 = Date.parse("2026-09-01T10:01:00.000Z");
		const row = (fromTaskId: string, toTaskId: string, at: string) => ({
			v: 1,
			at,
			fromTaskId,
			fromSeq: 1,
			fromProjectId: "p",
			toTaskId,
			toSeq: 2,
			toProjectId: "p",
			kind: "immediate" as const,
			body: "hi",
			bodyKind: "text" as const,
			status: "delivered" as const,
		});
		vi.spyOn(api.request, "readAgentMessageLog")
			// Page 1: contains alpha -> worker (t1) and beta -> worker (t2).
			.mockResolvedValueOnce({
				rows: [row("beta", "worker", "2026-09-01T10:01:00.000Z"), row("alpha", "worker", "2026-09-01T10:00:00.000Z")],
				oldestDay: "2026-09-01",
				retentionDays: 30,
				hasMore: false,
			})
			// Page 2 (eviction): alpha -> worker fell off the page; only beta -> worker + alpha -> api remain.
			.mockResolvedValueOnce({
				rows: [row("alpha", "api", "2026-09-01T10:05:00.000Z"), row("beta", "worker", "2026-09-01T10:01:00.000Z")],
				oldestDay: "2026-09-01",
				retentionDays: 30,
				hasMore: true,
			})
			// Page 3 (expansion): server supplies backfilled firstContacts with an even earlier contact.
			.mockResolvedValueOnce({
				rows: [row("alpha", "api", "2026-09-01T10:05:00.000Z"), row("beta", "worker", "2026-09-01T10:01:00.000Z")],
				firstContacts: { worker: { alpha: t1, beta: t2 } },
				oldestDay: "2026-09-01",
				retentionDays: 30,
				hasMore: false,
			});

		await loadTraffic("p");
		expect(getTrafficState("p").firstContacts.worker).toEqual({ alpha: t1, beta: t2 });
		await loadTraffic("p");
		expect(getTrafficState("p").firstContacts.worker).toEqual({ alpha: t1, beta: t2 });
		await loadTraffic("p", 1000);
		expect(getTrafficState("p").firstContacts.worker).toEqual({ alpha: t1, beta: t2 });
	});
});
