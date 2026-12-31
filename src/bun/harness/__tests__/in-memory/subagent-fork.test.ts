import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import * as pi from "../../pi-entry";
import type { HarnessTurnRequest } from "../../protocol";
import { type HarnessSubagentCall, subagentRequest } from "../../subagents";
import { startHarnessTurn } from "../../turn";

const roots: string[] = [];
afterEach(() => {
	vi.unstubAllGlobals();
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const usage = { input_tokens: 50, output_tokens: 5, total_tokens: 55 };
const task = "Check the agreed naming only";
const args = { task, role: "worker", fork: true };
function response(claude: boolean, name?: string) {
	const input = name === "subagent" ? args : {};
	const item = name ? { type: "function_call", id: "fc_1", call_id: "call_1", name, arguments: JSON.stringify(input), status: "completed" } : { type: "message", id: "msg_1", role: "assistant", status: "completed", content: [{ type: "output_text", text: "ok", annotations: [] }] };
	const events = claude ? [
		{ type: "message_start", message: { id: "m", type: "message", role: "assistant", model: "m", content: [], usage } },
		{ type: "content_block_start", index: 0, content_block: name ? { type: "tool_use", id: "toolu_1", name, input: {} } : { type: "text", text: "" } },
		{ type: "content_block_delta", index: 0, delta: name ? { type: "input_json_delta", partial_json: JSON.stringify(input) } : { type: "text_delta", text: "ok" } },
		{ type: "content_block_stop", index: 0 },
		{ type: "message_delta", delta: { stop_reason: name ? "tool_use" : "end_turn" }, usage: { output_tokens: 5 } },
		{ type: "message_stop" },
	] : [
		{ type: "response.created", response: { id: "r" } },
		{ type: "response.output_item.added", output_index: 0, item },
		{ type: "response.output_item.done", output_index: 0, item },
		{ type: "response.completed", response: { id: "r", status: "completed", output: [item], usage } },
	];
	return new Response(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
}

it.each([["anthropic", "claude-opus-5-5"], ["openai", "gpt-6.2-sol"]])("keeps the %s request prefix, not the parent's permissions or spend", async (provider, id) => {
	const root = mkdtempSync(join(tmpdir(), "dev3-fork-"));
	roots.push(root);
	writeFileSync(join(root, "auth.json"), JSON.stringify({ [provider]: { type: "api_key", key: "fake" } }));
	const bodies: Record<string, unknown>[] = [];
	const calls = [undefined, "subagent", undefined, "ask_user", "subagent", "context_list", undefined];
	const claude = provider === "anthropic";
	vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
		bodies.push(JSON.parse(await new Request(input, init).text()));
		return response(claude, calls.shift());
	});
	const parent: HarnessTurnRequest = { runId: "parent", taskId: "t", cwd: root, sessionDir: join(root, "sessions"), sessionId: "chat", prompt: "yes, merge it", model: { provider, id }, taskEnv: {}, foreignCode: false };
	let start: HarnessSubagentCall | undefined;
	const effects: string[] = [];
	const run = (request: HarnessTurnRequest) => startHarnessTurn(pi, root, request, () => {}, {
		launchSubagent: async (call) => { start = call; effects.push("launch"); return { ok: false, error: "held" }; },
		askUser: async () => { effects.push("question"); return { ok: false, error: "unexpected" }; },
	}).done;
	const first = await run({ ...parent, prompt: "We chose Rain as the name" });
	expect(first.outcome, first.error).toBe("settled");
	const stored = pi.SessionManager.open(first.sessionFile!);
	const old = stored.getBranch().find((entry) => entry.type === "message" && entry.message.role === "user")!;
	stored.appendContextEdit(old.id, { content: "We chose Rain (summary)" });
	const data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==";
	const result = await run({ ...parent, images: [{ data, mimeType: "image/png" }] });
	expect(result.outcome, result.error).toBe("settled");
	expect(start?.snapshot).toContain(data);
	expect(start?.snapshot).not.toContain("Rain as the name");
	const before = readFileSync(result.sessionFile!);
	const child = subagentRequest(parent, "1", { ...args, role: "worker" }, result.sessionFile);
	child.model = parent.model;
	child.subagent!.snapshot = start!.snapshot;
	const end = await run(child);
	expect(end.outcome, end.error).toBe("settled");
	expect(effects).toEqual(["launch"]);
	expect(readFileSync(result.sessionFile!)).toEqual(before);
	expect(end.usage?.output).toBe(20);
	const [original, fork] = [bodies[1], bodies[3]];
	for (const key of ["tools", "instructions", "system", "prompt_cache_key"]) expect(JSON.stringify(fork[key])).toBe(JSON.stringify(original[key]));
	const list = claude ? "messages" : "input";
	const plain = (value: unknown) => JSON.stringify(value);
	const prefix = original[list] as unknown[];
	expect(plain((fork[list] as unknown[]).slice(0, prefix.length))).toBe(plain(prefix));
	expect(plain(fork)).toContain("yes, merge it");
	expect(plain(fork)).toContain("No earlier grant");
	expect(plain(fork)).toContain(task);
	expect(plain(fork)).not.toContain(claude ? "toolu_1" : "call_1");
	expect(plain(fork)).toContain(data);
	expect(plain(bodies[4])).toMatch(/not found|unknown tool|not available/i);
	expect(plain(bodies[5])).toMatch(/not found|unknown tool|not available/i);
	expect(plain(bodies[6])).toContain("Your context,");
	const follow = await run({ ...child, prompt: "what name?", subagent: { role: "worker", fork: "chat", continues: true } });
	expect(follow.usage?.output).toBe(5);
	expect(plain(bodies[bodies.length - 1])).toContain("We chose Rain (summary)");
	const sent = bodies.length;
	const broken = await run({ ...child, sessionId: "different", subagent: { ...child.subagent!, snapshot: start!.snapshot!.replace("Rain (summary)", "unexpected change") } });
	expect(broken.outcome).toBe("error");
	expect(bodies).toHaveLength(sent);
});

it("refuses a fork without room for work before the host can launch or pay for it", async () => {
	const root = mkdtempSync(join(tmpdir(), "dev3-full-"));
	roots.push(root);
	writeFileSync(join(root, "auth.json"), JSON.stringify({ openai: { type: "api_key", key: "fake" } }));
	const bodies: string[] = [];
	vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
		bodies.push(await new Request(input, init).text());
		return response(false, bodies.length === 1 ? "subagent" : undefined);
	});
	const launchSubagent = vi.fn(async () => ({ ok: false as const, error: "unexpected" }));
	await startHarnessTurn(pi, root, { runId: "small", taskId: "t", cwd: root, sessionDir: root, sessionId: "small", prompt: "continue", model: { provider: "openai", id: "gpt-6.2-sol" }, taskEnv: {}, foreignCode: false }, () => {}, {
		launchSubagent,
		onSession: (session) => {
			if (session instanceof pi.AgentSession && session.model) session.agent.state.model = { ...session.model, contextWindow: 16_000 };
		},
	}).done;
	expect(launchSubagent).not.toHaveBeenCalled();
	expect(bodies[1]).toContain("Not enough context left");
});
