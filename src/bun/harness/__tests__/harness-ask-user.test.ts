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

	it("names the joined topic beside the answer, never inside it", async () => {
		const ended = (more: object) => load(() => ({ ok: true, status: "answered", questionId: "q-1", notice: "n", answer: "Yes", ...more })).ask.execute("c", { question: "Which?", async: false });
		const plain = await ended({});
		const joined = await ended({ joined: "d-1234abcd" });
		expect(joined.content[0]).toEqual(plain.content[0]);
		expect(joined.content.slice(1).some(({ text }) => text.includes("d-1234abcd"))).toBe(true);
	});

	it("gives a session that had dropped ask_user it back as a run starts, and leaves withdraw_question to its event", async () => {
		let active = ["bash"];
		let start = async () => {};
		const pi = {
			registerTool: () => {},
			on: (event: string, handler: () => Promise<void>) => void (event === "before_agent_start" && (start = handler)),
			getActiveTools: () => active,
			setActiveTools: (names: string[]) => void (active = names),
		};
		(askUserExtension(async () => ({ ok: false, error: "unused" })) as unknown as (api: typeof pi) => void)(pi);
		await start();
		expect(active).toEqual(["bash", "ask_user"]);
	});

	it("takes no urgent question without what waits for it, and no P0 on a sheet", async () => {
		const { ask, host } = load();
		const items = [{ question: "One?" }, { question: "Two?" }];
		await expect(ask.execute("c", { question: "Which?", priority: "P1", waits: " " })).rejects.toThrow("in waits");
		await expect(ask.execute("c", { question: "Which?", priority: "P0", waits: "the release", items })).rejects.toThrow("on its own card");
		expect(host).not.toHaveBeenCalled();
		await ask.execute("c", { question: "Which?" });
		await ask.execute("c", { question: "Which?", priority: "P1", waits: "the release" });
		expect(host.mock.calls.map(([call]) => call)).toMatchObject([{ priority: "P3" }, { priority: "P1", waits: "the release" }]);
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

describe("ask_user in a coordinator's chat", () => {
	const loadTopics = () => {
		const tools: Tool[] = [];
		const host = vi.fn(async (_call: HarnessAskCall): Promise<HarnessAskReply> => ({ ok: true, status: "pending", questionId: "q-1" }));
		(askUserExtension(host, { topics: true }) as unknown as (api: unknown) => void)({ registerTool: (tool: Tool) => tools.push(tool), on: () => {} });
		return { ask: tools[0], host };
	};
	const params = { question: "Allow the PR?", options: ["Yes", "No"], context: "The build fix is done and waits for a PR.", task: 4 };

	it("refuses a coordinator's question that names no task, and takes 0 as none", async () => {
		const { ask, host } = loadTopics();
		const { task: _task, ...unnamed } = params;
		for (const over of [{}, { topicId: "d-1" }, { task: -1 }, { task: 1.5 }]) {
			await expect(ask.execute("c1", { ...unnamed, ...over })).rejects.toThrow("task is required");
		}
		expect(host).not.toHaveBeenCalled();
		await ask.execute("c2", { ...unnamed, task: 0 });
		expect(host.mock.calls[0][0]).toMatchObject({ context: params.context });
		expect(host.mock.calls[0][0]).not.toHaveProperty("task");
	});

	it("refuses a question without context, a consequence missing or an advice that is no option", async () => {
		const { ask, host } = loadTopics();
		await expect(ask.execute("c1", { ...params, context: " " })).rejects.toThrow("context is required");
		await expect(ask.execute("c1", { ...params, context: "x".repeat(1_501) })).rejects.toThrow("1500");
		await expect(ask.execute("c1", { ...params, consequences: ["Only one"] })).rejects.toThrow("each option");
		await expect(ask.execute("c1", { ...params, recommended: "Maybe" })).rejects.toThrow("word for word");
		expect(host).not.toHaveBeenCalled();
	});
});

