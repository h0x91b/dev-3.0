import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { createAgentSession, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { afterEach, expect, it, vi } from "vitest";
import { keepCacheAnHour, takesHourCache } from "../../hour-cache";
import * as pi from "../../pi-entry";

const dir = mkdtempSync(join(tmpdir(), "dev3-hour-cache-"));
afterEach(() => {
	vi.unstubAllGlobals();
	rmSync(dir, { recursive: true, force: true });
});

const EVENTS = [
	{ type: "message_start", message: { id: "m", type: "message", role: "assistant", model: "m", content: [], usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 1_000_000, cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 1_000_000 } } } },
	{ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
	{ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } },
	{ type: "content_block_stop", index: 0 },
	{ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 0 } },
	{ type: "message_stop" },
];

it("asks Anthropic for one hour in a chat and five minutes in a subagent, and pays the hour's price", async () => {
	const bodies: string[] = [];
	vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
		bodies.push(await new Request(input, init).text());
		return new Response(EVENTS.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
	});
	const modelRuntime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null });
	await modelRuntime.setRuntimeApiKey("anthropic", "test");
	const model = modelRuntime.getModel("anthropic", "claude-opus-5-5")!;
	const run = async (subagent?: { role: "worker" }) => {
		const { session } = await createAgentSession({ cwd: dir, agentDir: dir, modelRuntime, model, sessionManager: SessionManager.inMemory(dir), settingsManager: SettingsManager.inMemory() });
		keepCacheAnHour(pi, session, modelRuntime, subagent);
		await session.prompt("one");
		session.dispose();
		return session.messages.find((message) => message.role === "assistant");
	};
	const reply = await run();
	await run({ role: "worker" });

	const lifetimes = bodies.map((body) => [...body.matchAll(/"cache_control":(\{[^}]*\})/g)].map(([, control]) => JSON.parse(control).ttl));
	expect(lifetimes).toHaveLength(2);
	expect(new Set(lifetimes[0])).toEqual(new Set(["1h"]));
	expect(new Set(lifetimes[1])).toEqual(new Set([undefined]));
	expect(reply).toMatchObject({ usage: { cacheWrite1h: 1_000_000, cost: { cacheWrite: model.cost.input * 2 } } });

	const bedrock = (id: string) => takesHourCache({ provider: "amazon-bedrock", api: "bedrock-converse-stream", id, baseUrl: "" });
	expect([bedrock("us.anthropic.claude-opus-5-6"), bedrock("anthropic.claude-haiku-4-5-20251001-v1:0")]).toEqual([true, true]);
	expect([bedrock("anthropic.claude-opus-4-1-20250805-v1:0"), bedrock("us.anthropic.claude-sonnet-4-20250514-v1:0"), bedrock("amazon.nova-pro-v1:0")]).toEqual([false, false, false]);
	expect(takesHourCache({ ...model, baseUrl: "https://proxy.example" })).toBe(false);
	expect(takesHourCache(modelRuntime.getModels("openai")[0])).toBe(false);
});
