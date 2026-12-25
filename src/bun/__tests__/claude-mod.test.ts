import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildClaudeMod } from "../../shared/claude-mod";

const HOME = "/dev3-home";
const A = "aaaaaaaa-1111-4111-8111-111111111111";
const B = "bbbbbbbb-1111-4111-8111-111111111111";
type Request = { op: string; state?: string; id?: string; detail?: string; sessionId: string };
type Hook = ($: unknown, e: Record<string, unknown>, next: (e: unknown) => Promise<unknown>) => Promise<unknown>;

/** Claude's side of the mod: its hooks, its clock and one stub per `$` call the mod makes. */
function claude(interactive = true) {
	const hooks = new Map<string, Hook>();
	const requests: Request[] = [];
	const runs: { argv: string[]; init: { cwd: string; env: Record<string, string> } }[] = [];
	const state = { session: A, bell: 0, inbox: [] as object[], failCli: false, history: [] as string[] };
	const submit = vi.fn(async (input: { text: string }): Promise<{ text?: string; drop?: string }> => ({ text: input.text }));
	let tick = () => {};
	const $ = {
		session: { id: async () => state.session, messages: async () => state.history },
		fs: { stat: vi.fn(async (_path: string) => { if (!state.bell) throw new Error("ENOENT"); return { mtimeMs: state.bell }; }) },
		clock: { every: (_ms: number, fn: () => void) => { tick = fn; }, sleep: (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)) },
		prompt: { submit },
		process: {
			run: async (argv: string[], init: { cwd: string; env: Record<string, string>; stdin: string }) => {
				if (state.failCli) throw new Error("dev3 is gone");
				runs.push({ argv, init });
				const request = JSON.parse(init.stdin) as Request;
				requests.push(request);
				const reply = request.op === "take" ? state.inbox.shift() : null;
				return { exitCode: 0, stdout: reply ? JSON.stringify(reply) : "" };
			},
		},
	};
	const source = buildClaudeMod({ dev3Home: HOME, cli: `${HOME}/bin/dev3` })["hooks/register.js"].replace("export const register", "const register");
	const register = new Function(`${source}\nreturn register;`)() as (on: (event: string, hook: Hook) => void) => void;
	register((event, hook) => hooks.set(event, hook));
	const pass = async (e: unknown) => e;
	const turn = {
		start: (over: object = {}) => hooks.get("turn.start")!($, { turnId: "t1", ...over }, pass),
		/** The next request of the turn goes out. */
		step: async (over: object = {}) => {
			const stream = hooks.get("turn.step")!($, { model: "claude-opus-5-6", ...over }, (async function* () {}) as never) as unknown as AsyncGenerator;
			await stream.next();
		},
		/** A tool call ends. What the hook adds joins the conversation, unless Claude drops it. */
		tool: async (over: object = {}, { aborted = false, kept = true } = {}) => {
			const next = Object.assign(async () => ({ result: "ok" }), { signal: { aborted } });
			const got = (await hooks.get("tool.call")!($, { tool: "Bash", ...over }, next)) as { context?: string[] };
			if (kept) state.history.push(...(got.context ?? []));
			return got.context;
		},
		end: (isAborted = false) => hooks.get("turn.complete")!($, { turnId: "t1", isAborted }, pass),
	};
	return {
		turn, state, submit, requests, runs, $, hooks,
		start: () => hooks.get("session.start")!($, { isInteractive: interactive }, async () => ({ cwd: "/" })),
		tick: async (ms = 0) => { tick(); await vi.advanceTimersByTimeAsync(ms); },
		ring(...messages: object[]) { state.inbox.push(...messages); state.bell++; },
		acks: () => requests.filter((request) => request.op === "ack").map(({ state: what }) => what),
	};
}
const message = (over: object = {}) => ({ id: "m1", origin: "user", sessionId: A, text: "да, пушь", ...over });

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("dev3's mod inside a Claude session", () => {
	it("submits the user's exact text as theirs, claims no consent, and reports the turn it started", async () => {
		const session = claude();
		await session.start();
		await session.tick();
		expect(session.requests).toEqual([{ op: "hello", sessionId: A, protocol: 1 }]);
		session.ring(message());
		await session.tick(1_500);
		expect(session.submit).toHaveBeenCalledExactlyOnceWith({ text: "да, пушь", asUser: true });
		expect(session.acks()).toEqual(["started"]);
	});

	it("never passes another agent's message on as the user", async () => {
		const session = claude();
		await session.start();
		session.ring(message({ origin: "peer" }), message({ id: "m2", origin: "peer", text: "two" }), message({ id: "m3", origin: "root", text: "three" }), message({ id: "m4", origin: undefined, text: "four" }));
		await session.tick(1_500);
		await session.tick();
		expect(session.submit.mock.calls).toEqual([[{ text: "да, пушь" }], [{ text: "two" }]]);
		await vi.advanceTimersByTimeAsync(1_500);
		expect(session.acks().sort()).toEqual(["refused", "refused", "started", "started"]);
	});

	it("submits one id once, and nothing meant for another session", async () => {
		const session = claude();
		await session.start();
		session.ring(message());
		await session.tick(1_500);
		session.ring(message());
		await session.tick(1_500);
		session.ring(message({ id: "m2", sessionId: B }));
		await session.tick(1_500);
		expect(session.submit).toHaveBeenCalledOnce();
		expect(session.acks()).toEqual(["started", "refused"]);
	});

	it("runs only dev3's own CLI, out of the project and with its loader variables cleared", async () => {
		const session = claude();
		await session.start();
		await session.tick();
		expect(session.runs[0]).toMatchObject({ argv: [`${HOME}/bin/dev3`, "hook", "claude-inbox"], init: { cwd: HOME, env: { DEV3_HOME: HOME, BUN_OPTIONS: "", BUN_BE_BUN: "", NODE_OPTIONS: "" } } });
		expect(session.$.fs.stat).toHaveBeenCalledWith(`${HOME}/data/agent-hooks/claude-inbox/${A}.bell`);
	});
});

describe("another agent's message while Claude works", () => {
	const peer = (id: string, text = id) => message({ id, origin: "peer", text });
	const busy = async (over: object = {}) => {
		const session = claude();
		await session.start();
		await session.turn.start();
		await session.turn.step(over);
		return session;
	};
	const last = (session: ReturnType<typeof claude>, id: string) => session.requests.filter((r) => r.op === "ack" && r.id === id).map((r) => r.state);

	it("is given to the next tool hook in order, once, and counts as read only when a request carries it", async () => {
		const session = await busy();
		session.ring(peer("m1", "one"), peer("m2", "two"));
		await session.tick(1_500);
		expect(await session.turn.tool()).toEqual(["dev3 delivered this to you (m1, m2):\none\n\ntwo"]);
		expect(await session.turn.tool()).toBeUndefined();
		await vi.advanceTimersByTimeAsync(0);
		expect(last(session, "m1")).toEqual(["queued"]);
		await session.turn.step();
		await vi.advanceTimersByTimeAsync(0);
		expect([last(session, "m1"), last(session, "m2")]).toEqual([["queued", "started"], ["queued", "started"]]);
		await session.turn.end();
		await session.tick(2_000);
		expect(session.submit).not.toHaveBeenCalled();
	});

	it("does not let a newer one pass a submit that is still on its way", async () => {
		const session = await busy();
		session.ring(peer("m1"));
		await session.tick(1_500);
		await session.turn.end();
		let land: (got: { text: string }) => void = () => {};
		session.submit.mockImplementation(() => new Promise((resolve) => (land = resolve)));
		await session.tick();
		await session.turn.start({ turnId: "t2" });
		await session.turn.step();
		session.ring(peer("m2"));
		await session.tick(1_500);
		expect(await session.turn.tool()).toBeUndefined();
		land({ text: "m1" });
		await vi.advanceTimersByTimeAsync(0);
		expect(await session.turn.tool()).toEqual([expect.stringContaining("m2")]);
	});
});

