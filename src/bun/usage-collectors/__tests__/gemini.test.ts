import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newUsageState } from "../../rpc-handlers/agent-usage-parse";
import { collectGeminiUsage } from "../gemini";

let home: string;
const timestamp = "2026-10-25T12:00:00Z";
function message(id = "message", tokens: Record<string, unknown> = { input: 1_000, output: 100, cached: 400, thoughts: 50, tool: 20, total: 1_170 }) {
	return { id, type: "gemini", timestamp, model: "gemini-2.5-pro", tokens, content: "private assistant text", toolCalls: [{ args: "private tool args" }] };
}
function write(path: string, body: unknown, jsonl = false): void {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, jsonl ? (body as unknown[]).map((row) => JSON.stringify(row)).join("\n") : JSON.stringify(body));
}
function path(name = "session-one.json", project = "project") {
	return join(home, ".gemini", "tmp", project, "chats", name);
}

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "dev3-gemini-usage-"));
	vi.stubEnv("GEMINI_CLI_HOME", "");
});
afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(home, { recursive: true, force: true });
});

describe("collectGeminiUsage", () => {
	it("deduplicates legacy JSON and migrated JSONL copies by session and message identity, but not across sessions", () => {
		write(path(), { sessionId: "session", messages: [message()] });
		write(path("session-one.jsonl"), [{ sessionId: "session" }, message()], true);
		const state = newUsageState();
		collectGeminiUsage(state, home);
		collectGeminiUsage(state, home);
		expect(state.records.size).toBe(1);

		// Repeated message ids in a distinct session count independently.
		write(path("session-two.json"), { sessionId: "session-two", messages: [message()] });
		const twoSessions = newUsageState();
		collectGeminiUsage(twoSessions, home);
		expect(twoSessions.records.size).toBe(2);
	});

	it("does not retain conversation content or inspect unrelated Gemini JSON stores", () => {
		write(path(), { sessionId: "session", messages: [message()], summary: "private summary" });
		write(join(home, ".gemini", "oauth_creds.json"), { sessionId: "credentials", messages: [message("secret")] });
		write(join(home, ".gemini", "tmp", "project", "other.json"), { sessionId: "unrelated", messages: [message("other")] });
		const state = newUsageState();
		collectGeminiUsage(state, home);
		expect(JSON.stringify([...state.records])).not.toMatch(/private|secret|unrelated|summary|toolCalls|content/);
		expect(state.records.size).toBe(1);
	});
});
