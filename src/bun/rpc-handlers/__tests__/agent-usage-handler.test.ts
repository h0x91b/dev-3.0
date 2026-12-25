import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../shared", () => ({
	log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("../../rate-limit-monitor", () => ({
	getAgentRateLimitsReport: vi.fn(),
}));

vi.mock("../../data", async (importOriginal) => ({
	...await importOriginal<typeof import("../../data")>(),
	loadProjects: vi.fn(async () => []),
	loadVirtualProjects: vi.fn(async () => []),
	loadTasks: vi.fn(async () => []),
}));

const testHome = await vi.hoisted(async () => {
	const { mkdtempSync } = await import("node:fs");
	const { tmpdir } = await import("node:os");
	const { join } = await import("node:path");
	const home = mkdtempSync(join(tmpdir(), "agent-usage-"));
	vi.stubEnv("DEV3_HOME", `${home}/.dev3.0`);
	return home;
});
vi.mock("node:os", async (importOriginal) => ({
	...await importOriginal<typeof import("node:os")>(),
	homedir: () => testHome,
}));

import { getAgentUsage, getTaskAgentUsage } from "../agent-usage";
import type { Project, Task } from "../../../shared/types";
import { USAGE_HISTORY_FILE } from "../../usage-history-store";
import { recordCursorHookUsage } from "../../usage-collectors/cursor";
import { buildClaudeUsageDays, buildCodexUsageDays } from "../agent-usage-parse";

let tempRoot: string;

function writeJsonl(path: string, entries: unknown[]): void {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, entries.map((entry) => JSON.stringify(entry)).join("\n"));
}

beforeEach(() => {
	vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline fixture")));
	tempRoot = testHome;
	mkdirSync(tempRoot, { recursive: true });
	vi.stubEnv("CLAUDE_CONFIG_DIR", join(tempRoot, "claude"));
	vi.stubEnv("CODEX_HOME", join(tempRoot, "codex"));
	vi.stubEnv("GEMINI_CLI_HOME", tempRoot);
	vi.stubEnv("COPILOT_HOME", join(tempRoot, ".copilot"));
	vi.stubEnv("XDG_DATA_HOME", join(tempRoot, "xdg-data"));
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
	rmSync(tempRoot, { recursive: true, force: true });
});

describe("getAgentUsage", () => {
	it("merges all five runtimes and retains added collectors after their source files disappear", async () => {
		const timestamp = "2026-10-20T12:00:00Z";
		writeJsonl(join(tempRoot, "claude", "projects", "repo", "session.jsonl"), [{
			type: "assistant", requestId: "claude", timestamp,
			message: { id: "claude", model: "claude-sonnet-4-6", usage: { input_tokens: 1_000_000 } },
		}]);
		writeJsonl(join(tempRoot, "codex", "sessions", "rollout-session.jsonl"), [
			{ type: "turn_context", payload: { model: "gpt-6.1-sol" } },
			{ type: "token_usage_record", timestamp, payload: { response_id: "codex", usage: { input_tokens: 1_000_000, output_tokens: 0 } } },
		]);
		const geminiRoot = join(tempRoot, ".gemini");
		const geminiFile = join(geminiRoot, "tmp", "project", "chats", "session.json");
		mkdirSync(dirname(geminiFile), { recursive: true });
		writeFileSync(geminiFile, JSON.stringify({ sessionId: "gemini", messages: [{
			id: "message", type: "gemini", timestamp, model: "gemini-unpriced-fixture",
			tokens: { input: 1_000_000, output: 0 }, content: "private gemini text",
		}] }));
		writeJsonl(join(tempRoot, ".copilot", "session-state", "session", "events.jsonl"), [{
			id: "shutdown", type: "session.shutdown", timestamp, data: {
				sessionStartTime: Date.parse(timestamp) - 60_000,
				modelMetrics: { "gpt-6.1-sol": { usage: { inputTokens: 1_000_000, outputTokens: 0 } } },
			},
		}]);
		expect(recordCursorHookUsage({
			hook_event_name: "afterAgentResponse", conversation_id: "cursor", generation_id: "generation",
			model: "gpt-6.1-sol", input_tokens: 1_000_000, output_tokens: 0, text: "private cursor text",
		}, Date.parse(timestamp), join(tempRoot, ".dev3.0"))).toBe(true);
		const first = await getAgentUsage();
		expect(first.days.map((row) => row.source).sort()).toEqual(["claude", "codex", "copilot", "cursor", "gemini"]);
		expect(first.days.reduce((sum, row) => sum + row.inputTokens, 0)).toBe(5_000_000);
		expect(first.days.reduce((sum, row) => sum + row.costUsd, 0)).toBe(9);
		expect(first.hasUnpricedModels).toBe(true);
		for (const root of [geminiRoot, join(tempRoot, ".copilot"), join(tempRoot, ".dev3.0", "usage")]) rmSync(root, { recursive: true });
		expect((await getAgentUsage()).days).toEqual(first.days);
	});

	it("splits cost into API key spend, plan-covered usage and unknown billing from each log's own evidence", async () => {
		const catalogFile = join(tempRoot, ".dev3.0", "model-catalog.json");
		mkdirSync(dirname(catalogFile), { recursive: true });
		writeFileSync(catalogFile, JSON.stringify({
			providers: [{ id: "router", kind: "openrouter", label: "OpenRouter" }],
			models: [{ id: "route", providerId: "router", name: "my-label", modelId: "openai/gpt-6.1-sol" }],
		}));
		const timestamp = "2026-10-20T12:00:00Z";
		const claude = (id: string, model = "claude-sonnet-4-6") => ({
			type: "assistant", requestId: id, timestamp, message: { id, model, usage: { input_tokens: 1_000_000 } },
		});
		const store = join(tempRoot, "claude", "projects", "repo");
		// The owner line is written after the first response, and the subagent has none of its own.
		writeJsonl(join(store, "plan.jsonl"), [claude("p1"), { type: "session-owner", accountUuid: "acc", sessionId: "plan" }]);
		writeJsonl(join(store, "plan", "subagents", "agent-a.jsonl"), [claude("p2")]);
		writeJsonl(join(store, "nologin.jsonl"), [claude("u1")]);
		writeJsonl(join(store, "routed.jsonl"), [claude("r1", "openrouter/my-label")]);
		writeJsonl(join(tempRoot, "codex", "sessions", "rollout-plan.jsonl"), [
			{ type: "session_meta", timestamp, payload: { id: "codex-plan" } },
			{ type: "turn_context", timestamp, payload: { model: "gpt-6-sol" } },
			{ type: "event_msg", timestamp, payload: {
				type: "token_count", rate_limits: { plan_type: "plus" },
				info: { last_token_usage: { input_tokens: 1_000_000, output_tokens: 0 }, total_token_usage: { input_tokens: 1_000_000, output_tokens: 0 } },
			} },
		]);

		const days = (await getAgentUsage()).days;
		const sum = (pick: (d: (typeof days)[number]) => number) => days.reduce((total, d) => total + pick(d), 0);
		const claudeDay = days.find((d) => d.source === "claude")!;
		// Sonnet input is $3/M: two plan responses, one unknown, and the routed one priced as its native model.
		expect(claudeDay).toMatchObject({ subscriptionCostUsd: 6, unclassifiedCostUsd: 3, apiCostUsd: 2 });
		expect(days.find((d) => d.source === "codex")).toMatchObject({ apiCostUsd: 0, unclassifiedCostUsd: 0 });
		expect(days.find((d) => d.source === "codex")!.subscriptionCostUsd).toBeGreaterThan(0);
		expect(sum((d) => d.apiCostUsd + d.subscriptionCostUsd + d.unclassifiedCostUsd)).toBeCloseTo(sum((d) => d.costUsd), 9);

		// The history keeps the split after every source log is gone.
		rmSync(join(tempRoot, "claude"), { recursive: true, force: true });
		rmSync(join(tempRoot, "codex"), { recursive: true, force: true });
		expect((await getAgentUsage()).days.find((d) => d.source === "claude")).toMatchObject({ subscriptionCostUsd: 6, unclassifiedCostUsd: 3, apiCostUsd: 2 });
	});

	it("keeps accumulated usage when an older log disappears while new usage is added", async () => {
		const entry = (id: string, input: number) => ({
			type: "assistant", requestId: id, timestamp: "2026-10-20T12:00:00Z",
			message: { id, model: "claude-sonnet-4-6", usage: { input_tokens: input } },
		});
		const oldFile = join(tempRoot, "claude", "projects", "repo", "old.jsonl");
		const liveFile = join(tempRoot, "claude", "projects", "repo", "live.jsonl");
		writeJsonl(oldFile, [entry("old", 1_000_000)]);
		writeJsonl(liveFile, [entry("live", 1_000_000)]);
		expect((await getAgentUsage()).days[0].costUsd).toBe(6);
		rmSync(oldFile);
		writeJsonl(liveFile, [entry("live", 1_000_000), entry("new", 500_000)]);
		const next = await getAgentUsage();
		expect(next.days[0]).toMatchObject({ inputTokens: 2_500_000, costUsd: 7.5 });
		expect((await getAgentUsage()).days[0].costUsd).toBe(7.5);
		rmSync(liveFile);
		expect((await getAgentUsage()).days[0].costUsd).toBe(7.5);
	});
});

describe("getAgentUsage incremental scan", () => {
	const claudeEntry = (id: string, timestamp: string, input = 1_000_000) => ({
		type: "assistant", requestId: id, timestamp,
		message: { id, model: "claude-sonnet-4-6", usage: { input_tokens: input } },
	});
	const claudeFile = (name: string) => join(tempRoot, "claude", "projects", "repo", name);
	const historyFile = () => join(tempRoot, ".dev3.0", USAGE_HISTORY_FILE);

	it("reports the same days cold, warm, and after a full rescan, matching a plain fold of every file", async () => {
		const snapshot = (output: number) => ({
			type: "assistant", requestId: "dup", timestamp: "2026-10-21T09:00:00Z",
			message: { id: "dup", model: "claude-sonnet-4-6", usage: { input_tokens: 10, output_tokens: output } },
		});
		const claude = {
			"a.jsonl": [claudeEntry("a1", "2026-10-20T12:00:00Z"), snapshot(5), "{truncated"],
			"b.jsonl": [snapshot(50), claudeEntry("b1", "2026-10-21T12:00:00Z", 300)],
			"b/subagents/agent-1.jsonl": [claudeEntry("sub", "2026-10-22T08:00:00Z", 70)],
		};
		for (const [name, entries] of Object.entries(claude)) writeJsonl(claudeFile(name), entries);
		const usage = (input: number, output: number) => ({ input_tokens: input, output_tokens: output });
		const codex = [
			{ type: "session_meta", payload: { id: "s" } },
			{ type: "turn_context", payload: { model: "gpt-5.1-codex" } },
			{ type: "event_msg", timestamp: "2026-10-21T10:00:00Z", payload: { type: "token_count", info: { last_token_usage: usage(100, 10), total_token_usage: usage(100, 10) } } },
			{ type: "event_msg", timestamp: "2026-10-21T10:00:01Z", payload: { type: "token_count", info: { last_token_usage: usage(100, 10), total_token_usage: usage(100, 10) } } },
			{ type: "event_msg", timestamp: "2026-10-22T10:00:00Z", payload: { type: "token_count", info: { last_token_usage: usage(40, 4), total_token_usage: usage(140, 14) } } },
		];
		writeJsonl(join(tempRoot, "codex", "sessions", "2026", "rollout-s.jsonl"), codex);

		const tokens = (days: { date: string; source: string; inputTokens: number; outputTokens: number }[]) =>
			days.map(({ date, source, inputTokens, outputTokens }) => ({ date, source, inputTokens, outputTokens }));
		const plain = [
			...buildClaudeUsageDays(Object.values(claude).flat()).days,
			...buildCodexUsageDays(codex).days,
		].sort((a, b) => a.startMs - b.startMs || a.source.localeCompare(b.source));

		const cold = (await getAgentUsage()).days;
		expect(tokens(cold)).toEqual(tokens(plain));
		expect((await getAgentUsage()).days).toEqual(cold);
		rmSync(historyFile());
		expect((await getAgentUsage()).days).toEqual(cold);
	});
});

describe("getTaskAgentUsage", () => {
	const task = { id: "abcdef12-0000-0000-0000-000000000000", seq: 7, title: "Fix it", status: "completed" } as Task;
	const SESSION = "11111111-2222-3333-4444-555555555555";
	const claudeLine = (id: string, usage: Record<string, unknown>, model = "claude-opus-4-8", timestamp = "2026-10-20T12:00:00Z") => ({
		type: "assistant", requestId: id, timestamp, message: { id, model, usage },
	});

	it("charges an Operations task on a user-chosen folder only for usage between its launch and its end", async () => {
		const ops = { id: "ops", path: "/ops", kind: "virtual" } as Project;
		const opsTask = {
			...task, opsWorkDir: "/Users/me/Downloads", createdAt: "2026-10-18T00:00:00Z",
			statusEnteredAt: "2026-10-21T00:00:00Z", status: "completed",
			movements: [
				{ id: "m0", at: "2026-10-18T00:00:00Z", kind: "created", to: "todo" },
				{ id: "m1", at: "2026-10-20T00:00:00Z", kind: "status", from: "todo", to: "in-progress" },
			],
		} as Task;
		const store = join(tempRoot, "claude", "projects", "-Users-me-Downloads");
		writeJsonl(join(store, "earlier.jsonl"), [claudeLine("before", { input_tokens: 5 }, "claude-opus-4-8", "2026-10-19T12:00:00Z")]);
		writeJsonl(join(store, `${SESSION}.jsonl`), [claudeLine("during", { input_tokens: 7 }, "claude-opus-4-8", "2026-10-20T12:00:00Z")]);
		writeJsonl(join(store, "later.jsonl"), [claudeLine("after", { input_tokens: 11 }, "claude-opus-4-8", "2026-10-22T12:00:00Z")]);

		const report = await getTaskAgentUsage(ops, opsTask);

		expect(report.workingDir).toBe("/Users/me/Downloads");
		expect(report.totals).toMatchObject({ messages: 1, inputTokens: 7 });
		expect(report.coverage.sharedWorkingDir).toBe(true);
	});
});
