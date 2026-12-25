import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newUsageState } from "../../rpc-handlers/agent-usage-parse";
import { collectCursorUsage, parseCursorHookUsage, recordCursorHookUsage } from "../cursor";

const TIMESTAMP = Date.parse("2026-10-25T12:00:00Z");
const PAYLOAD = {
	hook_event_name: "afterAgentResponse", conversation_id: "conversation-1", generation_id: "generation-1",
	model: "claude-4.5-sonnet", input_tokens: 120, output_tokens: 30,
	cache_read_tokens: 800, cache_write_tokens: 400,
};

describe("Cursor usage collection", () => {
	let root: string;
	beforeEach(() => { root = mkdtempSync(join(tmpdir(), "dev3-cursor-usage-")); });
	afterEach(() => { rmSync(root, { recursive: true, force: true }); });

	it("captures only model, counts, identity and timestamp, excluding hook content and credentials", () => {
		recordCursorHookUsage({
			...PAYLOAD, text: "private response", cwd: "/private/workspace", prompt: "private prompt",
			user_email: "private@example.com", env: { CURSOR_API_KEY: "secret-token" },
		}, TIMESTAMP, root);
		const stored = readFileSync(join(root, "usage", "cursor.jsonl"), "utf8");
		expect(JSON.parse(stored)).toEqual({
			key: 'cursor:["conversation-1","generation-1"]',
			record: { model: PAYLOAD.model, timestamp: TIMESTAMP, counts: {
				inputTokens: 120, outputTokens: 30, cacheReadInputTokens: 800, cacheCreationInputTokens: 400,
			} },
		});
	});

	it("replays duplicate hook delivery and repeated refreshes exactly once", () => {
		recordCursorHookUsage(PAYLOAD, TIMESTAMP, root);
		recordCursorHookUsage(PAYLOAD, TIMESTAMP + 100, root);
		const state = newUsageState();
		collectCursorUsage(state, root);
		collectCursorUsage(state, root);
		expect([...state.records.values()]).toEqual([{ ...parseCursorHookUsage(PAYLOAD, TIMESTAMP)!.usage, billing: "subscription" }]);
	});

	it("never fails an agent response if the local ledger cannot be written", () => {
		const file = join(root, "not-a-directory");
		writeFileSync(file, "occupied");
		expect(recordCursorHookUsage(PAYLOAD, TIMESTAMP, file)).toBe(false);
	});
});
