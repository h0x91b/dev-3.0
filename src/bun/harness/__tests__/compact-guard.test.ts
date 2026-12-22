import { describe, expect, it } from "vitest";
import { COMPACT_NEXT_STEP_TOKENS, COMPACT_REFUSED, COMPACT_REQUESTED, type CompactGuardInput, compactDeclined, compactExtension, compactVerdict } from "../compact-tool";
import { contextExtension } from "../context-edit";
import { MIN_RESERVE_TOKENS, reserveTokensFor } from "../../../shared/harness-context-limits";

type Branch = CompactGuardInput["branch"];
const reply = (tokens: number, stopReason = "stop"): Branch[number] => ({ type: "message", message: { role: "assistant", stopReason, usage: { totalTokens: tokens } } });
const toolResult: Branch[number] = { type: "message", message: { role: "toolResult" } };
const user: Branch[number] = { type: "message", message: { role: "user" } };
const edit: Branch[number] = { type: "context_edit" };

/** pi's settings for a window under dev3's hard limit, as `hardLimitOverrides` pins them. */
const settingsAt = (window: number, hard = 0.85) => ({ enabled: true, reserveTokens: reserveTokensFor(window, hard) });
const verdict = (tokens: number | null, window: number, options: Partial<CompactGuardInput> = {}) =>
	compactVerdict({ usage: { tokens, contextWindow: window }, settings: settingsAt(window), branch: [user, reply(tokens ?? 0)], cleanupQueued: false, ...options });

describe("the compact guard's verdict", () => {
	it("allows a next step of pi's own default reserve, 16,384 tokens", () => {
		expect(COMPACT_NEXT_STEP_TOKENS).toBe(MIN_RESERVE_TOKENS);
		expect(COMPACT_NEXT_STEP_TOKENS).toBe(16_384);
	});

	it("declines at 6k of 128k: pi compacts past 108.8k, so 102.8k are free", () => {
		expect(verdict(6_000, 128_000)).toEqual({ kind: "room", used: 6_000, compactsAt: 108_800, free: 102_800 });
	});

	it("declines exactly while one next step still fits under pi's threshold, and runs one token past it", () => {
		const at = 128_000 - reserveTokensFor(128_000, 0.85) - COMPACT_NEXT_STEP_TOKENS;
		expect(verdict(at, 128_000).kind).toBe("room");
		expect(verdict(at + 1, 128_000).kind).toBe("run");
		// Near or past pi's own point: the existing path, never a veto.
		expect(verdict(108_800, 128_000).kind).toBe("run");
		expect(verdict(130_000, 128_000).kind).toBe("run");
	});

	it("runs at the shape of the 221,413 / 272,000 reading, where 85 % leaves only 9,787 under pi's point", () => {
		expect(verdict(221_413, 272_000).kind).toBe("run");
		expect(verdict(217_027, 272_000).kind).toBe("run");
		expect(verdict(150_000, 272_000)).toMatchObject({ kind: "room", compactsAt: 231_200, free: 81_200 });
	});

	it("keeps its own 16,384-token next-step allowance under the 95 % default: on 272k it declines up to 239,232 and runs past it", () => {
		const at95 = { settings: settingsAt(272_000, 0.95) };
		// pi compacts past 255,616 (its 16,384 reserve floor, not 5 % = 13,600); a next step needs 16,384 more below that.
		expect(verdict(150_000, 272_000, at95)).toMatchObject({ kind: "room", compactsAt: 255_616, free: 105_616 });
		expect(verdict(239_232, 272_000, at95).kind).toBe("room");
		expect(verdict(239_233, 272_000, at95).kind).toBe("run");
		expect(verdict(255_616, 272_000, at95).kind).toBe("run");
	});

	it("uses the model's effective reserve: a custom hard limit, the account's own reserve, and a small window's floor", () => {
		// A per-model hard limit of 50 % on 128k: pi compacts past 64k.
		const half = { settings: settingsAt(128_000, 0.5) };
		expect(verdict(40_000, 128_000, half)).toMatchObject({ kind: "room", compactsAt: 64_000 });
		expect(verdict(50_000, 128_000, half).kind).toBe("run");
		// The account's own pi reserve of 4,096 wins over dev3's: pi compacts past 123,904.
		expect(verdict(100_000, 128_000, { settings: { enabled: true, reserveTokens: 4_096 } })).toMatchObject({ kind: "room", compactsAt: 123_904 });
		// A 32k window keeps a quarter as reserve: pi compacts past 24k, and a next step fits only under 7,616.
		expect(verdict(7_616, 32_000).kind).toBe("room");
		expect(verdict(8_000, 32_000).kind).toBe("run");
	});

	it("keeps every unknown or disabled case on the existing path", () => {
		const unknown: Partial<CompactGuardInput>[] = [
			{ usage: undefined },
			{ usage: { tokens: null, contextWindow: 128_000 } },
			{ usage: { tokens: 6_000, contextWindow: 0 } },
			{ settings: undefined },
			{ settings: { enabled: false, reserveTokens: 19_200 } },
			{ settings: { enabled: true, reserveTokens: 200_000 } },
		];
		for (const options of unknown) expect(verdict(6_000, 128_000, options).kind).toBe("run");
	});

	it("judges confirmed cleanup on the reply that measured it", () => {
		// Edits committed, then a reply read the smaller context: that reading decides.
		expect(verdict(60_000, 272_000, { branch: [user, reply(225_000), toolResult, edit, edit, reply(60_000)] }).kind).toBe("room");
		expect(verdict(225_000, 272_000, { branch: [user, reply(229_000), toolResult, edit, reply(225_000)] }).kind).toBe("run");
	});

	it("never lets a reading from before cleanup justify a compaction, even a high one", () => {
		// Committed edits no reply has measured yet: pi's figure is an estimate, whatever it says.
		expect(verdict(250_000, 272_000, { branch: [user, reply(250_000), toolResult, edit, edit] })).toEqual({ kind: "unmeasured", compactsAt: 231_200 });
		// A failed or stopped reply measured nothing.
		expect(verdict(250_000, 272_000, { branch: [user, reply(250_000), edit, reply(0, "error"), reply(240_000, "aborted")] }).kind).toBe("unmeasured");
		// Queued cleanup is no saving: not credited, and not yet measured either.
		expect(verdict(250_000, 272_000, { cleanupQueued: true }).kind).toBe("unmeasured");
	});

	it("judges failed cleanup on the reading it left: a fold that landed nothing changes nothing", () => {
		expect(verdict(225_000, 272_000, { branch: [user, reply(225_000), toolResult, toolResult] }).kind).toBe("run");
		expect(verdict(20_000, 272_000, { branch: [user, reply(20_000), toolResult] }).kind).toBe("room");
	});

	it("tells the agent the room, to go on, when to ask again, and the user's /compact", () => {
		const room = compactDeclined({ kind: "room", used: 6_000, compactsAt: 108_800, free: 102_800 });
		expect(room).toBe(
			"compact declined, nothing is queued: the context holds 6.0k tokens and pi compacts past 109k, so 103k are free, more than the 16.4k a next step needs. Keep working on the task, do not stop, and do no cleanup just to make compact run; one the meter says is on still goes on. Call compact again only when a meter line leaves less than 16.4k below 109k; pi compacts by itself past 109k. If the user asked for a compaction, tell them to send /compact, which always runs.",
		);
		const unmeasured = compactDeclined({ kind: "unmeasured", compactsAt: 231_200 });
		expect(unmeasured).toContain("your context edits since the last reply are not measured yet");
		expect(unmeasured).toContain("the next meter line shows the result");
		expect(unmeasured).toContain("send /compact, which always runs");
		for (const text of [room, unmeasured]) expect(text).not.toContain("finish this reply");
	});
});

describe("the compact tool under the guard", () => {
	type Handler = (event: unknown, ctx?: unknown) => unknown;
	interface Live {
		tokens: number | null;
		window: number;
		branch: Branch[number][];
		enabled: boolean;
		pending: boolean;
		queued: boolean;
		/** Whether a reply measured the context after everything on the branch; false: the branch ends in what it holds. */
		measured: boolean;
	}
	function load(live: Partial<Live> = {}) {
		const state: Live = { tokens: 6_000, window: 128_000, branch: [user], enabled: true, pending: false, queued: false, measured: true, ...live };
		const handlers = new Map<string, Handler>();
		let tool: { execute: (...args: unknown[]) => Promise<{ content: { text: string }[]; details: unknown }> } | null = null;
		const compactions: { onComplete: () => void; onError: (error: Error) => void }[] = [];
		const ran: Promise<void>[] = [];
		const settingsAsked: unknown[] = [];
		const handle = compactExtension((done) => ran.push(done), {
			settings: (model) => {
				settingsAsked.push(model);
				return { enabled: state.enabled, reserveTokens: reserveTokensFor(state.window, 0.85) };
			},
			cleanupQueued: () => state.queued,
		});
		handle.factory({ on: (event: string, fn: Handler) => handlers.set(event, fn), registerTool: (t: never) => (tool = t) } as never);
		const model = { provider: "p", id: "m" };
		const ctx = {
			model,
			getContextUsage: () => ({ tokens: state.tokens, contextWindow: state.window }),
			sessionManager: { getBranch: () => [...state.branch, ...(state.measured && state.tokens !== null ? [reply(state.tokens)] : [])] },
			hasPendingMessages: () => state.pending,
			compact: (options: (typeof compactions)[number]) => compactions.push(options),
		};
		return {
			state,
			call: async () => {
				const result = await tool!.execute("c", {}, undefined, undefined, ctx);
				return { text: result.content[0].text, details: result.details };
			},
			emit: (event: string, payload: unknown = {}) => handlers.get(event)?.(payload, ctx),
			compactions,
			ran,
			settingsAsked,
			model,
			notice: handle.notice,
			takeResume: handle.takeResume,
		};
	}

	it("declines with room left, queues nothing, owes nothing, and reads pi's settings for the model in use", async () => {
		const tool = load();
		const declined = await tool.call();
		expect(declined.text).toMatch(/^compact declined, nothing is queued/);
		expect(declined.details).toEqual({ requested: false });
		expect(tool.settingsAsked).toEqual([tool.model]);
		tool.emit("agent_before_settle");
		expect(tool.compactions).toEqual([]);
		expect([tool.notice(), tool.takeResume()]).toEqual([null, false]);
	});

	it("does not spend the turn's one request on a decline: once the room is gone, it runs once, then refuses", async () => {
		const tool = load();
		expect((await tool.call()).text).toMatch(/^compact declined/);
		tool.state.tokens = 100_000;
		expect((await tool.call()).text).toBe(COMPACT_REQUESTED);
		expect((await tool.call()).text).toBe(COMPACT_REFUSED);
		tool.emit("agent_before_settle");
		expect(tool.compactions).toHaveLength(1);
	});

	it("waits for a reply to measure committed cleanup, then judges on that reply", async () => {
		// Edits committed after a 250k reply, none measured yet: pi's 240k is an estimate, and it decides nothing.
		const tool = load({ tokens: 240_000, window: 272_000, branch: [user, reply(250_000), toolResult, edit, edit], measured: false });
		expect((await tool.call()).text).toContain("not measured yet");
		// The next reply measured 60k: room.
		tool.state.measured = true;
		tool.state.tokens = 60_000;
		expect((await tool.call()).text).toMatch(/^compact declined, nothing is queued: the context holds 60.0k tokens and pi compacts past 231k/);
		// Had it measured 225k, the request runs.
		tool.state.tokens = 225_000;
		expect((await tool.call()).text).toBe(COMPACT_REQUESTED);
	});

	it("declines while cleanup is still queued, then runs once the queue committed and a reply still reads high", async () => {
		const tool = load({ tokens: 229_000, window: 272_000, queued: true });
		expect((await tool.call()).text).toContain("not measured yet");
		tool.state.queued = false;
		expect((await tool.call()).text).toBe(COMPACT_REQUESTED);
	});

	it("leaves an unknown size and pi's compaction turned off on the existing path", async () => {
		expect((await load({ tokens: null }).call()).text).toBe(COMPACT_REQUESTED);
		expect((await load({ enabled: false }).call()).text).toBe(COMPACT_REQUESTED);
	});

	it("runs as before without a guard or without pi's tool context", async () => {
		type Tool = { execute: (...args: unknown[]) => Promise<{ content: { text: string }[] }> };
		const register = (handle: ReturnType<typeof compactExtension>): Tool => {
			const tools: Tool[] = [];
			handle.factory({ on: () => {}, registerTool: (t: never) => tools.push(t) } as never);
			return tools[0];
		};
		const unguarded = register(compactExtension(() => {}));
		expect((await unguarded.execute("c", {}, undefined, undefined, { getContextUsage: () => ({ tokens: 1, contextWindow: 128_000 }) })).content[0].text).toBe(COMPACT_REQUESTED);
		const guarded = register(compactExtension(() => {}, { settings: () => ({ enabled: true, reserveTokens: 19_200 }), cleanupQueued: () => false }));
		expect((await guarded.execute("c", {})).content[0].text).toBe(COMPACT_REQUESTED);
	});

	it("keeps queued input, pi's own compaction, a stop and the resume untouched after a decline", async () => {
		// Queued input at settle: nothing was requested, so nothing waits for it and nothing runs.
		const steered = load({ pending: true });
		await steered.call();
		steered.emit("agent_before_settle");
		steered.state.pending = false;
		steered.emit("agent_before_settle");
		expect(steered.compactions).toEqual([]);
		// pi's threshold compaction after a decline: no resume is owed, no second summary is queued.
		const threshold = load();
		await threshold.call();
		threshold.emit("message_end", { message: { role: "assistant" } });
		threshold.emit("session_compact");
		threshold.emit("agent_before_settle");
		expect([threshold.compactions.length, threshold.takeResume(), threshold.notice()]).toEqual([0, false, null]);
		// A stop or a failed compaction elsewhere: the declined request has nothing to report.
		const stopped = load();
		await stopped.call();
		stopped.emit("session_compact_failed", { aborted: true });
		expect([stopped.notice(), stopped.takeResume()]).toEqual([null, false]);
	});

	it("still compacts once and resumes once when the request runs near the limit", async () => {
		const tool = load({ tokens: 100_000 });
		expect((await tool.call()).text).toBe(COMPACT_REQUESTED);
		tool.emit("agent_before_settle");
		tool.emit("session_compact");
		tool.compactions[0].onComplete();
		await tool.ran[0];
		expect([tool.compactions.length, tool.takeResume(), tool.takeResume()]).toEqual([1, true, false]);
	});
});

describe("context edits the guard may not credit", () => {
	it("reports queued drafts until the boundary commits them", async () => {
		const handlers = new Map<string, (event?: unknown) => unknown>();
		const tools = new Map<string, { execute: (...args: unknown[]) => Promise<unknown> }>();
		let queued = () => true;
		contextExtension((read) => (queued = read))({
			on: (event: string, fn: () => unknown) => handlers.set(event, fn),
			registerTool: (tool: { name: string }) => tools.set(tool.name, tool as never),
		} as never);
		expect(queued()).toBe(false);
		const message = (id: string, role: string, content: unknown, extra: Record<string, unknown> = {}) => {
			const msg = { role, content, ...extra };
			return { sourceEntry: { id, type: "message", message: msg }, messages: [msg] };
		};
		const entries = [
			message("u1", "user", "go"),
			message("a1", "assistant", [{ type: "toolCall", id: "t1", name: "read", arguments: {} }]),
			message("r1", "toolResult", [{ type: "text", text: "x".repeat(4_000) }], { toolCallId: "t1", toolName: "read" }),
			message("a2", "assistant", [{ type: "text", text: "ok" }]),
		];
		const ctx = { sessionManager: { buildSessionProjection: () => ({ entries }) } };
		await tools.get("context_edit")!.execute("e", { edits: [{ id: "r1", action: "replace", text: "a long read, no longer needed" }] }, undefined, undefined, ctx);
		expect(queued()).toBe(true);
		expect(handlers.get("turn_end")?.()).toMatchObject({ entries: [{ type: "context_edit", targetId: "r1" }] });
		expect(queued()).toBe(false);
	});
});
