import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../pty-server", () => ({ registerExternalPtySession: vi.fn() }));
vi.mock("../settings", () => ({ loadSettings: vi.fn(async () => ({})) }));

import type { AccountLoginState, AgentAccount, AgentAccountKind } from "../../shared/agent-accounts";
import { LoginNotReadyError, type PreparedAccountLogin } from "../agent-accounts";
import { ACCOUNT_LOGIN_POLL_MS, ACCOUNT_LOGIN_SUCCESS_LINGER_MS, createAccountLoginManager, loginEnv, type AccountLoginDeps, type LoginSpawnOptions } from "../account-login-terminal";
import type { ExternalPtySession, ExternalPtyViewer } from "../pty-server";

/** Hand-cranked clock: every timer fires only when the test advances it. */
function fakeClock() {
	let now = 1_000;
	let seq = 0;
	const timers = new Map<number, { at: number; fn: () => void }>();
	return {
		now: () => now,
		setTimer: (fn: () => void, ms: number) => {
			seq += 1;
			timers.set(seq, { at: now + ms, fn });
			return seq;
		},
		clearTimer: (handle: unknown) => {
			timers.delete(handle as number);
		},
		async advance(ms: number) {
			const target = now + ms;
			for (;;) {
				const due = [...timers.entries()].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
				if (!due) break;
				timers.delete(due[0]);
				now = due[1].at;
				due[1].fn();
				await flush();
			}
			now = target;
			await flush();
		},
	};
}

async function flush() {
	for (let i = 0; i < 5; i++) await Promise.resolve();
}

interface FakeProc {
	argv: string[];
	opts: LoginSpawnOptions;
	writes: string[];
	sizes: [number, number][];
	signals: (string | undefined)[];
	exit(code: number | null): void;
	closed: boolean;
}

function setup(overrides: Partial<AccountLoginDeps> = {}) {
	const clock = fakeClock();
	const procs: FakeProc[] = [];
	const identity = new Set<string>();
	const registered = new Set<string>();
	const discarded: string[] = [];
	const discardCalls: string[] = [];
	const pushes: { kind: AgentAccountKind; state: AccountLoginState | null }[] = [];
	const viewerSessions = new Map<string, ExternalPtySession>();
	let ids = 0;
	const complete = vi.fn(async (kind: AgentAccountKind, accountId: string, _ctx?: { signal: AbortSignal; stillWanted: () => boolean }): Promise<AgentAccount> => {
		if (!identity.has(accountId)) throw new LoginNotReadyError("not yet");
		registered.add(accountId);
		return { id: accountId, kind, label: "new@example.com" } as AgentAccount;
	});
	const deps: AccountLoginDeps = {
		prepare: vi.fn(async (kind: AgentAccountKind, opts: { deviceAuth: boolean }): Promise<PreparedAccountLogin> => {
			ids += 1;
			const accountId = `acc-${ids}`;
			const args = kind === "claude" ? ["/login"] : opts.deviceAuth ? ["login", "--device-auth"] : ["login"];
			return {
				accountId,
				loginCommand: `${kind} ${args.join(" ")}`,
				launch: { command: kind, args, env: { [kind === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME"]: `/staged/${accountId}` }, cwd: `/staged/${accountId}` },
			};
		}),
		complete,
		hasIdentity: (_kind, accountId) => identity.has(accountId),
		addWithoutLogin: (kind, accountId) => {
			registered.add(accountId);
			return { id: accountId, kind, label: "Account 1" } as AgentAccount;
		},
		discard: (_kind, accountId) => {
			discardCalls.push(accountId);
			if (registered.has(accountId)) return false;
			discarded.push(accountId);
			return true;
		},
		touchStaged: vi.fn(),
		sweepAbandoned: vi.fn(),
		resolveExecutable: async (_kind, command) => `/usr/local/bin/${command}`,
		spawnLogin: (argv, opts) => {
			let resolveExit!: (code: number | null) => void;
			const exited = new Promise<number | null>((r) => { resolveExit = r; });
			const proc: FakeProc = {
				argv,
				opts,
				writes: [],
				sizes: [],
				signals: [],
				closed: false,
				exit: (code) => resolveExit(code),
			};
			procs.push(proc);
			return {
				terminal: {
					write: (d) => proc.writes.push(d),
					resize: (c, r) => proc.sizes.push([c, r]),
					close: () => { proc.closed = true; },
				},
				exited,
				kill: (signal) => {
					proc.signals.push(signal);
					resolveExit(null);
				},
			};
		},
		registerViewerSession: (key, session) => {
			viewerSessions.set(key, session);
			return () => viewerSessions.delete(key);
		},
		push: (state, kind) => pushes.push({ kind, state }),
		now: clock.now,
		setTimer: clock.setTimer,
		clearTimer: clock.clearTimer,
		platform: "darwin",
		env: { PATH: "/usr/bin", CLAUDECODE: "1" },
		headless: false,
		...overrides,
	};
	const manager = createAccountLoginManager(deps);
	/** Open the sign-in and click "Start sign-in". */
	const startRunning = async (kind: AgentAccountKind, opts: { remoteViewer: boolean }) => manager.start(kind, opts).then((state) => (state.phase === "ready" ? manager.begin(state.loginId) : state));
	return { manager, startRunning, deps, clock, procs, identity, registered, discarded, discardCalls, pushes, viewerSessions, complete };
}

function viewer() {
	const sent: string[] = [];
	const v: ExternalPtyViewer & { sent: string[]; closed: boolean } = {
		sent,
		closed: false,
		sendText: (text) => sent.push(text),
		close: () => { v.closed = true; },
	};
	return v;
}

describe("account login manager", () => {
	let env: ReturnType<typeof setup>;
	beforeEach(() => {
		env = setup();
	});

	it("opening a sign-in spawns nothing: no process, no executable lookup, no status probe, no polling", async () => {
		const resolveExecutable = vi.spyOn(env.deps, "resolveExecutable");
		const spawnLogin = vi.spyOn(env.deps, "spawnLogin");
		for (const kind of ["claude", "codex", "omp", "pi"] as const) {
			const state = await env.manager.start(kind, { remoteViewer: false });
			expect(state).toMatchObject({ phase: "ready", sessionKey: null, manualCommand: expect.any(String) });
			env.manager.close(state.loginId);
		}
		await env.clock.advance(ACCOUNT_LOGIN_POLL_MS * 5);
		expect(resolveExecutable).not.toHaveBeenCalled();
		expect(spawnLogin).not.toHaveBeenCalled();
		expect(env.complete).not.toHaveBeenCalled();
		expect(env.procs).toHaveLength(0);
	});

	it("succeeds only through the existing verification, then stops the lingering REPL", async () => {
		await env.startRunning("claude", { remoteViewer: false });
		await env.clock.advance(ACCOUNT_LOGIN_POLL_MS * 3);
		expect(env.complete).not.toHaveBeenCalled();

		env.identity.add("acc-1");
		await env.clock.advance(ACCOUNT_LOGIN_POLL_MS);
		const state = env.manager.get("claude")!;
		expect(state.phase).toBe("succeeded");
		expect(state.account?.label).toBe("new@example.com");
		expect(env.procs[0].signals).toEqual([]);

		await env.clock.advance(ACCOUNT_LOGIN_SUCCESS_LINGER_MS);
		expect(env.procs[0].signals).toEqual(["SIGTERM"]);

		// Done: the verified account's dir is never even offered for deletion.
		env.manager.close(state.loginId);
		expect(env.discardCalls).toEqual([]);
		expect(env.pushes[env.pushes.length - 1]).toEqual({ kind: "claude", state: null });
	});

	it("a real verification error (duplicate) fails, stops the process, and Close discards the staged dir", async () => {
		env.complete.mockRejectedValueOnce(new Error('This account is already added ("work")'));
		const state = await env.startRunning("claude", { remoteViewer: false });
		env.identity.add("acc-1");
		await env.clock.advance(ACCOUNT_LOGIN_POLL_MS);

		expect(env.manager.get("claude")).toMatchObject({ phase: "failed", error: 'This account is already added ("work")' });
		expect(env.procs[0].signals).toEqual(["SIGTERM"]);
		env.manager.close(state.loginId);
		expect(env.discarded).toEqual(["acc-1"]);
	});

	it("cancel stops only its own process and releases only its unregistered dir", async () => {
		const claude = await env.startRunning("claude", { remoteViewer: false });
		await env.startRunning("codex", { remoteViewer: false });
		const v = viewer();
		env.viewerSessions.get(claude.sessionKey!)!.attach(v);

		env.manager.close(claude.loginId);

		expect(env.procs[0].signals).toEqual(["SIGTERM"]);
		expect(env.procs[1].signals).toEqual([]);
		expect(env.discarded).toEqual(["acc-1"]);
		expect(v.closed).toBe(true);
		expect(env.viewerSessions.has(claude.sessionKey!)).toBe(false);
		expect(env.manager.get("codex")?.phase).toBe("running");
	});

	it("pushes carry phase only — never terminal output", async () => {
		await env.startRunning("claude", { remoteViewer: false });
		env.procs[0].opts.onData("https://example.com/oauth?code=SECRET\r\n");
		env.procs[0].exit(1);
		await flush();
		expect(JSON.stringify(env.pushes)).not.toContain("SECRET");
	});
});

describe("loginEnv", () => {
	it("unsets env that would authenticate the CLI, even after spawn merges process.env back in", () => {
		const base = { ANTHROPIC_API_KEY: "k", CLAUDE_CODE_USE_BEDROCK: "1", CLAUDE_CODE_OAUTH_TOKEN: "t", OPENAI_API_KEY: "o", PATH: "/bin" };
		// What src/bun/spawn.ts hands Bun: process.env underneath, our env on top.
		const merged = (env: Record<string, string | undefined>) => ({ ...base, ...env });
		const claude = merged(loginEnv(base, {}, "claude"));
		expect(claude.ANTHROPIC_API_KEY).toBeUndefined();
		expect(claude.CLAUDE_CODE_USE_BEDROCK).toBeUndefined();
		expect(claude.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
		expect(claude.PATH).toBe("/bin");
		expect(merged(loginEnv(base, {}, "codex")).OPENAI_API_KEY).toBeUndefined();
	});
});

