import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildClaudeMod, CLAUDE_MOD_DIR_PREFIX, writeClaudeMod } from "../../shared/claude-mod";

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
	const state = { session: A, bell: 0, inbox: [] as object[], failCli: false };
	const submit = vi.fn(async (input: { text: string }): Promise<{ text?: string; drop?: string }> => ({ text: input.text }));
	let tick = () => {};
	const $ = {
		session: { id: async () => state.session },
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
	return {
		state, submit, requests, runs, $, hooks,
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
		session.ring(message({ origin: "peer" }), message({ id: "m2", origin: "peer", atNextStep: true, text: "two" }), message({ id: "m3", origin: "root", text: "three" }), message({ id: "m4", origin: undefined, text: "four" }));
		await session.tick(1_500);
		expect(session.submit.mock.calls).toEqual([[{ text: "да, пушь" }], [{ text: "two", wait: false }]]);
		expect(session.acks().sort()).toEqual(["refused", "refused", "started", "started"]);
	});

	it("says queued while Claude works and started only when the turn begins", async () => {
		const session = claude();
		let begin: (got: { text: string }) => void = () => {};
		session.submit.mockImplementation(() => new Promise((resolve) => (begin = resolve)));
		await session.start();
		session.ring(message());
		await session.tick(60_000);
		expect(session.acks()).toEqual(["queued"]);
		begin({ text: "да, пушь" });
		await vi.advanceTimersByTimeAsync(0);
		expect(session.acks()).toEqual(["queued", "started"]);
	});

	it.each([
		["dropped with Claude's reason", async () => ({ drop: "the session was stopped" }), "dropped", "the session was stopped"],
		["altered when another mod rewrote it", async () => ({ text: "no" }), "altered", undefined],
		["failed when Claude refuses the call", async () => { throw new Error("no"); }, "failed", "no"],
	])("reports %s", async (_what, answer, state, detail) => {
		const session = claude();
		session.submit.mockImplementation(answer as never);
		await session.start();
		session.ring(message());
		await session.tick(1_500);
		expect(session.requests[session.requests.length - 1]).toEqual({ op: "ack", sessionId: A, id: "m1", state, ...(detail ? { detail } : {}) });
	});

	it.each(["/clear", "!rm -rf .", "# remember", " /compact", "  "])("never submits %j", async (text) => {
		const session = claude();
		await session.start();
		session.ring(message({ text }));
		await session.tick(1_500);
		expect(session.submit).not.toHaveBeenCalled();
		expect(session.acks()).toEqual(["refused"]);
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

	it("drops a queued message once the person starts another conversation, and links that one", async () => {
		const session = claude();
		session.submit.mockImplementation(() => new Promise(() => {}));
		await session.start();
		session.ring(message());
		await session.tick(1_500);
		session.state.session = B;
		const hook = session.hooks.get("prompt.submit")!;
		const next = vi.fn(async (e: unknown) => e);
		expect(await hook(session.$, { text: "да, пушь", origin: { kind: "plugin" } }, next)).toEqual({ drop: expect.any(String) });
		const typed = { text: "да, пушь", origin: { kind: "human" } };
		expect(await hook(session.$, typed, next)).toBe(typed);
		await session.tick();
		expect(session.requests.filter((request) => request.op === "hello").map((request) => request.sessionId)).toEqual([A, B]);
	});

	it("runs only dev3's own CLI, out of the project and with its loader variables cleared", async () => {
		const session = claude();
		await session.start();
		await session.tick();
		expect(session.runs[0]).toMatchObject({ argv: [`${HOME}/bin/dev3`, "hook", "claude-inbox"], init: { cwd: HOME, env: { DEV3_HOME: HOME, BUN_OPTIONS: "", BUN_BE_BUN: "", NODE_OPTIONS: "" } } });
		expect(session.$.fs.stat).toHaveBeenCalledWith(`${HOME}/data/agent-hooks/claude-inbox/${A}.bell`);
	});

	it("asks nothing while no bell rings, survives a closed dev3, and stays out of a headless run", async () => {
		const session = claude();
		await session.start();
		for (let n = 0; n < 5; n++) await session.tick(1_000);
		expect(session.requests.map((request) => request.op)).toEqual(["hello"]);
		session.state.failCli = true;
		session.ring(message());
		await session.tick(1_500);
		expect(session.submit).not.toHaveBeenCalled();
		const headless = claude(false);
		await headless.start();
		await headless.tick();
		expect(headless.requests).toEqual([]);
	});
});

it("is written once per content, so a running session's folder never changes", () => {
	vi.useRealTimers();
	const dev3Home = mkdtempSync(join(tmpdir(), "claude-mod-"));
	try {
		const first = writeClaudeMod({ dev3Home, cli: "/a/dev3" });
		const { mtimeMs } = statSync(join(first, "hooks/register.js"));
		expect(writeClaudeMod({ dev3Home, cli: "/a/dev3" })).toBe(first);
		expect(statSync(join(first, "hooks/register.js")).mtimeMs).toBe(mtimeMs);
		expect(writeClaudeMod({ dev3Home, cli: "/b/dev3" })).not.toBe(first);
		const folders = readdirSync(join(dev3Home, "data/agent-hooks"));
		expect(folders).toHaveLength(2);
		expect(folders.every((name) => name.startsWith(CLAUDE_MOD_DIR_PREFIX))).toBe(true);
	} finally {
		rmSync(dev3Home, { recursive: true, force: true });
	}
});
