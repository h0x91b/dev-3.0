import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { afterEach, expect, it, vi } from "vitest";
import { takesToolsLater, toolsOnTime } from "../../tools-on-time";
import type { ExtensionFactory } from "../../turn";

const dir = mkdtempSync(join(tmpdir(), "dev3-late-tools-"));
afterEach(() => vi.unstubAllGlobals());
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const sse = (events: { type: string }[]) => new Response(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
const usage = { input_tokens: 1, output_tokens: 1 };
const claude = (call: boolean) => [
	{ type: "message_start", message: { id: "m", type: "message", role: "assistant", model: "m", content: [], usage } },
	{ type: "content_block_start", index: 0, content_block: call ? { type: "tool_use", id: "toolu_1", name: "ask_user", input: {} } : { type: "text", text: "" } },
	...(call ? [] : [{ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } }]),
	{ type: "content_block_stop", index: 0 },
	{ type: "message_delta", delta: { stop_reason: call ? "tool_use" : "end_turn" }, usage: { output_tokens: 1 } },
	{ type: "message_stop" },
];
const gpt = (call: boolean) => {
	const item = call ? { type: "function_call", id: "fc_1", call_id: "call_1", name: "ask_user", arguments: "{}", status: "completed" } : { type: "message", id: "msg_1", role: "assistant", status: "completed", content: [{ type: "output_text", text: "ok", annotations: [] }] };
	return [
		{ type: "response.created", response: { id: "r" } },
		{ type: "response.output_item.added", output_index: 0, item },
		{ type: "response.output_item.done", output_index: 0, item },
		{ type: "response.completed", response: { id: "r", status: "completed", output: [item], usage: { ...usage, total_tokens: 2 } } },
	];
};

const NOTICE = "Answer in that thread with reply_in_discussion.";
/** What a cache marker or a request's own id says is no part of the cached prefix. */
const plain = (value: unknown) => JSON.stringify(value, (key, each) => (key === "cache_control" ? undefined : each));

it.each([
	["anthropic", "claude-opus-5-5", claude, "messages"],
	["openai", "gpt-6.2-sol", gpt, "input"],
] as const)("a tool that arrives in a running %s chat adds to the request and changes nothing before it", async (provider, id, answer, list) => {
	const bodies: Record<string, unknown>[] = [];
	vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
		bodies.push(JSON.parse(await new Request(input, init).text()));
		return sse(answer(bodies.length === 1));
	});
	const modelRuntime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null });
	await modelRuntime.setRuntimeApiKey(provider, "test");
	const model = modelRuntime.getModel(provider, id)!;
	const settingsManager = SettingsManager.inMemory();
	const late = toolsOnTime([], false);
	const tools: ExtensionFactory = (pi) => {
		for (const name of ["ask_user", "withdraw_question", "reply_in_discussion", "context_edit"]) pi.registerTool({ name, label: name, description: `${name} does it`, parameters: { type: "object", properties: {} } as never, execute: async () => (late.hear(NOTICE), await session.steer(NOTICE), { content: [{ type: "text", text: "asked" }], details: {} }) });
	};
	const resourceLoader = new DefaultResourceLoader({ cwd: dir, agentDir: dir, settingsManager, extensionFactories: [{ name: "tools", factory: tools as never }, { name: "late", factory: late.factory as never }] });
	await resourceLoader.reload();
	const { session } = await createAgentSession({ cwd: dir, agentDir: dir, modelRuntime, model, settingsManager, resourceLoader, sessionManager: SessionManager.inMemory(dir) });
	late.start([], takesToolsLater(model));
	await session.prompt("one");
	session.dispose();

	expect(bodies).toHaveLength(2);
	const [first, second] = bodies;
	expect(plain(first)).not.toMatch(/withdraw_question|reply_in_discussion|context_edit/);
	expect(plain(second)).toContain("withdraw_question does it");
	// The message a running turn got came with the tool to answer it.
	expect(plain(second)).toContain("reply_in_discussion does it");
	expect(plain(second)).not.toContain("context_edit");
	for (const part of ["system", "tools", "instructions"]) expect(plain(second[part])).toBe(plain(first[part]));
	const [before, now] = [first[list], second[list]] as unknown[][];
	expect(now.slice(0, before.length).map(plain)).toEqual(before.map(plain));
});
