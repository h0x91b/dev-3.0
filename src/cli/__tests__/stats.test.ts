import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { handleApprovals, handleStats, productivityEventActiveSince, usageDayOverlapsSince } from "../commands/stats";
import type { CliContext } from "../context";
import type { ParsedArgs } from "../args";
import type { AgentUsageDay, CliResponse, ProductivityStatEvent, TaskUsageReport, TaskUsageTotals } from "../../shared/types";
import type { PendingApprovalSummary } from "../../shared/agent-approval";

vi.mock("../socket-client", () => ({ sendRequest: vi.fn() }));
vi.mock("../context", async (importOriginal) => ({
	...(await importOriginal<typeof import("../context")>()),
	readProjectDirect: vi.fn((id: string) => (KNOWN_PROJECTS.includes(id) ? { id, name: "p", path: "/p" } : null)),
}));

import { sendRequest } from "../socket-client";
const mockSend = vi.mocked(sendRequest);

const SOCKET = "/tmp/test.sock";
const CTX: CliContext = { projectId: "proj-001", taskId: "aaaaaaaa-1111-2222-3333-444444444444", socketPath: SOCKET };
const PROJECT_A = "aaaaaaaa-0000-0000-0000-000000000001";
const PROJECT_B = "bbbbbbbb-0000-0000-0000-000000000002";
const KNOWN_PROJECTS = [PROJECT_A, PROJECT_B];

// Typed against the app's own types: renaming a field there breaks lint here,
// which is the warning that the --json contract is about to change.
function statEvent(overrides: Partial<ProductivityStatEvent> = {}): ProductivityStatEvent {
	return {
		taskId: "t1", seq: 12, projectId: PROJECT_A, projectName: "dev-3.0", projectKind: "git", title: "Add stats CLI",
		status: "completed", createdAt: "2026-10-01T10:00:00.000Z", movedAt: "2026-10-02T10:00:00.000Z",
		lifecycleStartedAt: null, insertions: 120, deletions: 30, files: 4, liveStats: false, agentId: null,
		groupId: null, variantIndex: null, statusEnteredAt: null, focusMs: 0, focusByHour: {}, movements: [],
		movementsDropped: 0, hibernated: false, configId: null,
		...overrides,
	};
}

function usageDay(overrides: Partial<AgentUsageDay> = {}): AgentUsageDay {
	return {
		date: "2026-10-20", startMs: new Date(2026, 9, 20).getTime(), source: "claude", inputTokens: 1500,
		outputTokens: 2_500_000, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, costUsd: 3.5,
		apiCostUsd: 1, subscriptionCostUsd: 2, unclassifiedCostUsd: 0.5, fullyPriced: true,
		...overrides,
	};
}

function approval(overrides: Partial<PendingApprovalSummary> = {}): PendingApprovalSummary {
	return {
		requestId: "r1", kind: "complete", taskId: "task-1", projectId: PROJECT_A, taskTitle: "Finish", seqLabel: "42",
		projectName: "dev-3.0", requesterTaskId: null, requesterSeq: null, requesterTitle: null, requesterSenderId: null, reason: null,
		createdAt: "2026-10-27T08:00:00.000Z",
		autoApproveAt: null, heldByUser: false, shown: false,
		...overrides,
	};
}

function usageTotals(overrides: Partial<TaskUsageTotals> = {}): TaskUsageTotals {
	return {
		messages: 12, inputTokens: 300, outputTokens: 40_000, cacheWriteTokens: 150_000, cacheWrite5mTokens: 0, cacheWrite1hTokens: 150_000,
		cacheReadTokens: 2_000_000, costUsd: 4.3, fullyPriced: true,
		...overrides,
	};
}

function taskUsageReport(overrides: Partial<TaskUsageReport> = {}): TaskUsageReport {
	return {
		taskId: "t1", projectId: PROJECT_A, seq: 11, title: "Fix heartbeats", status: "completed",
		workingDir: "/w/88145048/worktree", worktreeExists: false,
		totals: usageTotals(), models: [{ model: "claude-opus-5-5", ...usageTotals() }],
		coverage: {
			transcriptFiles: 3, subagentTranscriptFiles: 1, resumedTranscriptFiles: 0, uncoveredArchivedSessions: 0, unsupportedArchivedSessions: 0,
			sharedWorkingDir: false, sources: ["claude"],
			firstAt: "2026-09-30T14:45:54.381Z", lastAt: "2026-09-30T15:57:21.940Z",
		},
		...overrides,
	};
}

const ok = (data: unknown): CliResponse => ({ id: "x", ok: true, data });
const args = (flags: Record<string, string> = {}): ParsedArgs => ({ positional: [], flags });
const json = () => JSON.parse(stdout);

let stdout: string;
let spies: Array<{ mockRestore(): void }>;

beforeEach(() => {
	stdout = "";
	spies = [
		vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => { stdout += String(chunk); return true; }),
		vi.spyOn(process.stderr, "write").mockImplementation(() => true),
		vi.spyOn(process, "exit").mockImplementation((code?: string | number | null) => { throw new Error(`EXIT_${code ?? 0}`); }),
	];
	mockSend.mockReset();
});

afterEach(() => spies.forEach((spy) => spy.mockRestore()));

describe("dev3 stats productivity", () => {
	it("prints a versioned JSON object, across all projects by default", async () => {
		mockSend.mockResolvedValue(ok({ events: [statEvent(), statEvent({ taskId: "t2", projectId: PROJECT_B })], generatedAt: "G" }));
		await handleStats("productivity", args({ json: "true" }), SOCKET, CTX);
		expect(mockSend).toHaveBeenCalledWith(SOCKET, "stats.productivity", {});
		expect(json()).toMatchObject({ schemaVersion: 1, generatedAt: "G", since: null, projectId: null });
		expect(json().events).toHaveLength(2);
		expect(json().events[0].seq).toBe(12);
	});
});

describe("activity filters", () => {
	it("counts a task touched after the cutoff by any timestamp, and keeps a usage day the cutoff falls inside", () => {
		const since = "2026-10-10T00:00:00.000Z";
		expect(productivityEventActiveSince(statEvent(), since)).toBe(false);
		expect(productivityEventActiveSince(statEvent({ movements: [{ at: "2026-10-11T00:00:00.000Z", to: "in-progress" }] }), since)).toBe(true);
		expect(productivityEventActiveSince(statEvent({ statusEnteredAt: "2026-10-10T00:00:00.000Z" }), since)).toBe(true);
		expect(usageDayOverlapsSince(usageDay(), new Date(2026, 9, 20, 18).toISOString())).toBe(true);
		expect(usageDayOverlapsSince(usageDay(), new Date(2026, 9, 21).toISOString())).toBe(false);
	});
});

describe("dev3 stats usage --task", () => {
	it("asks the app for one task, scoped to the shell's project, and prints the versioned report", async () => {
		mockSend.mockResolvedValue(ok(taskUsageReport()));
		await handleStats("usage", args({ task: "seq:11", json: "true" }), SOCKET, CTX);
		expect(mockSend).toHaveBeenCalledWith(SOCKET, "stats.taskUsage", { taskId: "seq:11", projectId: "proj-001" });
		expect(json()).toMatchObject({
			schemaVersion: 1, seq: 11, worktreeExists: false,
			totals: { cacheWrite1hTokens: 150_000, costUsd: 4.3 }, coverage: { subagentTranscriptFiles: 1 },
		});
		await handleStats("usage", args({ task: "seq:11", project: PROJECT_B, json: "true" }), SOCKET, CTX);
		expect(mockSend, "--project picks another board").toHaveBeenCalledWith(SOCKET, "stats.taskUsage", { taskId: "seq:11", projectId: PROJECT_B });
	});
});

describe("dev3 stats prices", () => {
	const OPUS = { input: 4, output: 20, cacheWrite5m: 5, cacheWrite1h: 8, cacheRead: 0.2 };
	const pricesArgs = (models: string[], json = true): ParsedArgs => ({
		positional: [], flags: { ...(json ? { json: "true" } : {}), ...(models.length ? { model: models[models.length - 1] } : {}) },
		repeated: models.length ? { model: models } : {},
	});

	it("prints exactly the agreed contract, priced and unpriced; says built-in and asks for every seen model without --model", async () => {
		mockSend.mockResolvedValue(ok({ fetchedAt: 0, models: [{ model: "claude-opus-5-5[1m]", rate: OPUS }, { model: "mystery", rate: null }] }));
		await handleStats("prices", pricesArgs(["claude-opus-5-5[1m]", "mystery"]), SOCKET, CTX);
		expect(mockSend).toHaveBeenCalledWith(SOCKET, "stats.prices", { models: ["claude-opus-5-5[1m]", "mystery"] });
		expect(json()).toEqual({
			schemaVersion: 1, currency: "USD", unit: "per 1M tokens", source: "refreshed", fetchedAt: "1970-01-01T00:00:00.000Z",
			models: [{ model: "claude-opus-5-5[1m]", priced: true, ...OPUS }, { model: "mystery", priced: false }],
		});
		stdout = "";
		mockSend.mockResolvedValue(ok({ fetchedAt: null, models: [] }));
		await handleStats("prices", pricesArgs([]), SOCKET, CTX);
		expect(mockSend).toHaveBeenCalledWith(SOCKET, "stats.prices", {});
		expect(json()).toMatchObject({ source: "built-in", fetchedAt: null, models: [] });
	});
});

describe("dev3 approvals list", () => {
	it("prints pending requests, filtered by --project", async () => {
		mockSend.mockResolvedValue(ok({ requests: [approval(), approval({ requestId: "r2", projectId: PROJECT_B })] }));
		await handleApprovals("list", args({ json: "true", project: PROJECT_A }), SOCKET, CTX);
		expect(mockSend).toHaveBeenCalledWith(SOCKET, "approvals.list", {});
		expect(json()).toMatchObject({ schemaVersion: 1, projectId: PROJECT_A, requests: [{ requestId: "r1" }] });
		expect(json().requests).toHaveLength(1);
	});

	it("names who asked for a launch and shows the agent's reason on one line", async () => {
		mockSend.mockResolvedValue(ok({ requests: [
			approval({ kind: "launch", requesterSeq: 33 }),
			approval({ requestId: "r2", kind: "launch", requesterSenderId: "openclaw", heldByUser: true }),
		] }));
		await handleApprovals("list", args(), SOCKET, CTX);
		expect(stdout).toContain("#33");
		expect(stdout).toContain("sender openclaw");
		expect(stdout).toContain("held by user");
		stdout = "";
		mockSend.mockResolvedValue(ok({ requests: [approval({ kind: "launch", reason: "Move off the\nexhausted account" })] }));
		await handleApprovals("list", args(), SOCKET, CTX);
		expect(stdout).toContain("REASON");
		expect(stdout).toContain("Move off the exhausted account");
	});
});

