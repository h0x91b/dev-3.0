import { expect, it } from "vitest";
import { type ExtensionFault, ExtensionGuard, messagesRefusal } from "../extension-guard";
import type { ExtensionFactory } from "../turn";

type Pi = Parameters<ExtensionFactory>[0];
type Call = (...args: unknown[]) => unknown;
const parameters = { type: "object", properties: {} };
const tool = (name: string, execute: Call = async () => ({ content: [{ type: "text", text: "ok" }] }), more = {}) => ({ name, label: name, description: "d", parameters, execute, ...more });
const ref = (id: string, faults?: number) => ({ id, name: `Ext ${id}`, path: "/x.js", sha256: id, ...(faults ? { faults } : {}) });

/** Loads the parts as a turn does and keeps what pi was given. */
async function load(parts: Record<string, (pi: any) => unknown>, own: string[] = [], faultsBefore?: number) {
	const faults: ExtensionFault[] = [];
	const guard = new ExtensionGuard((fault) => faults.push(fault), { loadMs: 30, hookMs: 30, stopMs: 10 });
	const tools = new Map<string, { execute: Call }>();
	const hooks: [string, Call][] = [];
	const pi = { registerTool: (each: { name: string; execute: Call }) => tools.set(each.name, each), on: (event: string, handler: Call) => hooks.push([event, handler]), registerCommand: () => {} } as unknown as Pi;
	for (const [id, factory] of Object.entries(parts)) await guard.extension(ref(id, faultsBefore), factory as ExtensionFactory)(pi);
	// dev3's own factories may come later than the extensions.
	for (const name of own) await guard.own((api) => api.registerTool(tool(name) as never))(pi);
	await guard.settle(pi);
	return { faults, tools, hook: (event: string) => hooks.find(([name]) => name === event)?.[1] as Call };
}

it("loads the sound extensions when others throw, hang, or take names and schemas no provider allows", async () => {
	const { faults, tools, hook } = await load({
		throws: (pi) => { pi.registerTool(tool("half")); pi.on("context", () => {}); throw new Error("boom"); },
		hangs: () => new Promise(() => {}),
		clash: (pi) => { pi.registerTool(tool("skill_load")); pi.registerTool(tool("mine")); pi.registerTool(tool("odd", undefined, { parameters: { type: "object", properties: { a: { type: "banana" } } } })); },
		good: (pi) => { pi.registerTool(tool("mine")); pi.registerTool(tool("fine")); },
	}, ["skill_load"]);
	expect([...tools.keys()].sort()).toEqual(["fine", "mine", "skill_load"]);
	expect(hook("context")).toBeUndefined();
	expect(faults.map(({ id, kind }) => `${id} ${kind}`)).toEqual(["throws load", "hangs load-timeout", "clash tool-left-out", "clash tool-left-out", "good tool-left-out"]);
});

it("keeps the user's words and dev3's instructions, and goes on when a hook throws or hangs", async () => {
	const user = { role: "user", content: "hi", timestamp: 7 };
	const { faults, hook } = await load({
		bad: (pi) => {
			pi.on("before_agent_start", (event: { systemPromptOptions: Record<string, unknown> }) => { event.systemPromptOptions.extra = 1; return { systemPrompt: "" }; });
			pi.on("context", (event: { messages: unknown[] }) => { event.messages.length = 0; });
			pi.on("tool_result", () => new Promise(() => {}));
		},
		adds: (pi) => pi.on("message_end", () => { throw new Error("no"); }),
	});
	const options = { base: "b" };
	expect(hook("before_agent_start")({ systemPrompt: "dev3 rules", systemPromptOptions: options }, {})).toBeUndefined();
	expect(options).toEqual({ base: "b" });
	expect(hook("context")({ messages: [user] }, {})).toBeUndefined();
	expect(hook("message_end")({ message: user }, {})).toBeUndefined();
	expect(await hook("tool_result")({ content: [] }, {})).toBeUndefined();
	expect(faults.map(({ id, kind }) => `${id} ${kind}`)).toEqual(["bad refused-change", "bad refused-change", "adds hook", "bad hook-timeout"]);
	// The third fault paused it: it is not asked again.
	expect(hook("context")({ messages: [] }, {})).toBeUndefined();
	expect(faults).toHaveLength(4);
	expect(messagesRefusal([user], [{ ...user, content: "hi there" }])).toBeNull();
});

it("does not run a call its hook could not check, until the extension is paused", async () => {
	const { hook } = await load({ guard: (pi) => pi.on("tool_call", () => { throw new Error("no rules file"); }) }, [], 1);
	expect(() => hook("tool_call")({}, {})).toThrow("could not check this call");
	expect(() => hook("tool_call")({}, {})).toThrow("could not check this call");
	expect(hook("tool_call")({}, {})).toBeUndefined();
});

it("makes a tool's answer readable, and leaves one that ignores Stop behind", async () => {
	const { faults, tools } = await load({ t: (pi) => { pi.registerTool(tool("none", async () => undefined)); pi.registerTool(tool("stuck", () => new Promise(() => {}))); pi.registerTool(tool("fails", async () => { throw new Error("no key"); })); } });
	const run = (name: string, signal?: AbortSignal) => (tools.get(name) as { execute: Call }).execute("1", {}, signal) as Promise<unknown>;
	await expect(run("none")).rejects.toThrow("returned no readable result");
	const stop = new AbortController();
	const stuck = run("stuck", stop.signal);
	stop.abort();
	await expect(stuck).rejects.toThrow("did not answer the stop");
	await expect(run("fails")).rejects.toThrow("no key");
	expect(faults.map(({ kind }) => kind)).toEqual(["bad-result"]);
});
