import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { newUsageState } from "../../rpc-handlers/agent-usage-parse";
import { collectCopilotUsage } from "../copilot";

const START = Date.parse("2026-09-30T20:00:00Z");
const TIME = "2026-09-30T21:00:00Z";
const usage = (input = 100, output = 30) => ({ inputTokens: input, outputTokens: output, cacheReadTokens: 40, cacheWriteTokens: 10 });
const shutdown = (id = "shutdown-1", input = 100, output = 30, timestamp = TIME, start = START) => ({
	type: "session.shutdown", id, timestamp,
	data: { sessionStartTime: start, totalPremiumRequests: 3, totalNanoAiu: 9e9,
		modelMetrics: { "claude-sonnet-4.6": { usage: usage(input, output), requests: { count: 3, cost: 2 }, totalNanoAiu: 9e9 } } },
});

describe("Copilot CLI durable usage", () => {
	let home: string;
	beforeEach(() => { home = mkdtempSync(join(tmpdir(), "dev3-copilot-usage-")); });
	afterEach(() => { rmSync(home, { recursive: true, force: true }); });

	function write(events: unknown[], directory = "session-1", tail = ""): void {
		const root = join(home, "session-state", directory);
		mkdirSync(root, { recursive: true });
		writeFileSync(join(root, "events.jsonl"), events.map((event) => JSON.stringify(event)).join("\n") + tail);
	}

	it("counts each model once rather than adding duplicated agent subtotals", () => {
		const event = shutdown();
		Object.assign(event.data.modelMetrics, { "gpt-5.4": { usage: usage(200, 60) } });
		Object.assign(event.data, { agentMetrics: { main: { modelMetrics: event.data.modelMetrics } } });
		write([event]);
		const state = newUsageState();
		collectCopilotUsage(state, home);
		expect([...state.records.values()].map((record) => [record.model, record.counts.outputTokens])).toEqual([
			["claude-sonnet-4.6", 30], ["gpt-5.4", 60],
		]);
	});

	it("deduplicates repeated scans and copied session logs by native session and event IDs", () => {
		const events = [{ type: "session.start", data: { sessionId: "native-session" } }, shutdown(), shutdown()];
		write(events);
		write(events, "copied-session");
		const state = newUsageState();
		collectCopilotUsage(state, home);
		collectCopilotUsage(state, home);
		expect(state.records.size).toBe(1);
	});
});
