import { describe, expect, it, vi } from "vitest";
import { askUserExtension, type HarnessAskCall, type HarnessAskReply, idleText } from "../ask-user";

interface Tool {
	name: string;
	exposure: string;
	description: string;
	promptGuidelines: string[];
	parameters: { required: string[]; properties: Record<string, unknown> };
	execute: (id: string, params: Record<string, unknown>, signal?: AbortSignal) => Promise<{ content: { text: string }[]; details: Record<string, unknown>; terminate?: boolean }>;
}

function load(reply: (call: HarnessAskCall) => HarnessAskReply | Promise<HarnessAskReply> = () => ({ ok: true, status: "pending", questionId: "q-1" })) {
	const tools: Tool[] = [];
	const host = vi.fn(async (call: HarnessAskCall) => reply(call));
	const pi = { registerTool: (tool: Tool) => tools.push(tool), on: () => {} };
	(askUserExtension(host) as unknown as (api: typeof pi) => void)(pi);
	const [ask, withdraw] = tools;
	return { ask, withdraw, host };
}

const said = async (result: ReturnType<Tool["execute"]>) => (await result).content[0].text;

describe("ask_user", () => {
	it("says a timeout is unanswered, never consent, and names idle time only when it was measured", async () => {
		const timeout = (more: object) => load(() => ({ ok: true, status: "timeout", questionId: "q-1", notice: "n", ...more })).ask.execute("c", { question: "Which?", async: false });
		const known = await said(timeout({ idleSeconds: 720 }));
		expect(known).toMatch(/^Unanswered timeout: .*q-1 within 5 minutes/);
		expect(known).toMatch(/never permission or a refusal/);
		expect(known).toContain("no keyboard or mouse input for 12 min");
		expect(known).toMatch(/stays open/);
		expect(await said(timeout({}))).not.toMatch(/keyboard|idle|away/);
		expect((await timeout({})).details).toEqual({ questionId: "q-1", status: "timeout", notice: "n" });
		for (const unknown of [null, undefined, Number.NaN, -1]) expect(idleText(unknown)).toBe("");
	});

	it("lets go at once when the turn stops, and reports what the host refused", async () => {
		const { ask } = load(() => new Promise<HarnessAskReply>(() => {}));
		const stop = new AbortController();
		const waiting = ask.execute("c", { question: "Which?", async: false }, stop.signal);
		stop.abort();
		await expect(waiting).rejects.toThrow(/stopped while it waited.*stays open/);
		await expect(ask.execute("c", { question: "Which?" }, stop.signal)).rejects.toThrow(/stopped/);
		await expect(load(() => ({ ok: false, error: "Not asked: 8 wait" })).ask.execute("c", { question: "Which?" })).rejects.toThrow("Not asked: 8 wait");
	});
});

