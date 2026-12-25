import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../pane-input", () => ({ pinTaskPane: vi.fn() }));
vi.mock("../port-scanner", () => ({ collectProcessInfo: vi.fn() }));
vi.mock("../agent-process-signature", () => ({ readAgentProcessSignature: vi.fn(), isSameAgentProcess: vi.fn() }));
vi.mock("../native-task-panes", () => ({ nativeTaskPanesState: vi.fn(), nativeTaskPaneCommandsStrict: vi.fn() }));
vi.mock("../tmux", () => ({
	DEFAULT_TMUX_SOCKET: "dev3",
	PANE_ID_PID_FORMAT: { formatString: "#{pane_id}\t#{pane_pid}" },
	PANE_START_COMMAND_FORMAT: { formatString: "#{pane_id}\t#{pane_start_command}" },
	SERVER_IDENTITY_FORMAT: { formatString: "#{socket_path}\t#{pid}" },
	taskSessionName: (id: string) => `dev3-${id}`,
	tmux: { listPanes: vi.fn() },
}));

import { pinTaskPane } from "../pane-input";
import { collectProcessInfo } from "../port-scanner";
import { isSameAgentProcess, readAgentProcessSignature } from "../agent-process-signature";
import { nativeTaskPaneCommandsStrict, nativeTaskPanesState } from "../native-task-panes";
import { tmux } from "../tmux";
import { captureScheduledMessageAuthor, captureSenderAgent, exitedAgentPaneIds, liveAgentPaneIds, readPaneAgentIdentity, resolveScheduledMessageAuthorPane, taskLeftWithIdleShells, taskMainAgentLiveness } from "../scheduled-message-author";
import type { PaneSessionEntry, Task } from "../../shared/types";

const TMUX_SOCKET_PATH = "/private/tmp/tmux-501/dev3";
const TMUX_SERVER_PID = 4242;
/** The CLI's own `$TMUX`: the task's server, session 0. */
const TMUX_ENV = `${TMUX_SOCKET_PATH},${TMUX_SERVER_PID},0`;

/** A synthetic machine: processes plus the tmux panes (root pid each) on one server generation. */
type Proc = { pid: number; ppid: number; args: string; start?: string };
let procs: Proc[];

let panes: Record<string, number>;
let serverToken: string;
let startCommands: Record<string, string>;

/**
 * Two agents in one task (A in %1, B in %2), an AI Review agent in %3 that is not
 * in `sessionState`, and %4, a plain shell split a human types in. Each agent pane
 * is `launch script → agent → tool shell → dev3`, exactly as a live pane looks.
 */
function machine(): void {
	serverToken = "gen-1";
	startCommands = {};
	panes = { "%1": 100, "%2": 200, "%3": 300, "%4": 400 };
	procs = [
		{ pid: 100, ppid: 50, args: "/opt/homebrew/bin/zsh /tmp/dev3-task-cmd.sh" },
		{ pid: 101, ppid: 100, args: "/Users/me/.local/bin/claude --session-id conv-a" },
		{ pid: 102, ppid: 101, args: "/bin/zsh -c dev3 message --in 30m" },
		{ pid: 103, ppid: 102, args: "/Users/me/.dev3.0/bin/dev3 message --in 30m" },
		{ pid: 200, ppid: 50, args: "/opt/homebrew/bin/zsh /tmp/dev3-task-cmd.sh" },
		{ pid: 201, ppid: 200, args: "/Users/me/.local/bin/claude --session-id conv-b" },
		{ pid: 202, ppid: 201, args: "/bin/zsh -c dev3 message" },
		{ pid: 203, ppid: 202, args: "/Users/me/.dev3.0/bin/dev3 message" },
		{ pid: 300, ppid: 50, args: "bash /tmp/dev3-task-col-agent.sh" },
		{ pid: 301, ppid: 300, args: "node /usr/local/bin/codex" },
		{ pid: 302, ppid: 301, args: "bash -lc dev3 message" },
		{ pid: 303, ppid: 302, args: "/Users/me/.dev3.0/bin/dev3 message" },
		{ pid: 400, ppid: 50, args: "-zsh" },
		{ pid: 403, ppid: 400, args: "/Users/me/.dev3.0/bin/dev3 message" },
		{ pid: 410, ppid: 400, args: "bash" },
		{ pid: 411, ppid: 410, args: "/Users/me/.dev3.0/bin/dev3 message" },
		{ pid: 420, ppid: 400, args: "node /usr/local/bin/some-wrapper" },
		{ pid: 421, ppid: 420, args: "/Users/me/.dev3.0/bin/dev3 message" },
	];
}

/** The agent in `pane` exits; the launch script `exec`s a shell into the SAME root pid. */
function agentExits(rootPid: number): void {
	const agent = procs.find((p) => p.ppid === rootPid)!;
	const doomed = new Set([agent.pid]);
	for (const p of procs) if (doomed.has(p.ppid)) doomed.add(p.pid);
	procs = procs.filter((p) => !doomed.has(p.pid));
	procs.find((p) => p.pid === rootPid)!.args = "-zsh";
}

function sig(pid: number): string {
	const p = procs.find((x) => x.pid === pid);
	return p ? `${pid}@${(p.start ?? "Mon Oct  5 09:00:00 2026").replace(/\s+/g, " ")}` : "";
}

function pane(paneId: string | null, sessionId: string | null): PaneSessionEntry {
	return { paneId, agentCmd: "claude", sessionId, agentId: "claude", configId: null };
}

function task(panesList: PaneSessionEntry[] = [pane("%1", "conv-a"), pane("%2", "conv-b")], extra: Partial<Task> = {}): Task {
	return { id: "task-1", projectId: "p", seq: 7, status: "in-progress", sessionState: { panes: panesList }, ...extra } as unknown as Task;
}

beforeEach(() => {
	vi.clearAllMocks();
	machine();
	vi.mocked(pinTaskPane).mockImplementation(async (t, paneId) =>
		panes[paneId]
			? { ok: true, incarnation: { backend: "tmux", taskId: t.id, paneId, sessionName: "s", serverToken } }
			: { ok: false, reason: "pane-absent", detail: "gone" });
	vi.mocked(tmux.listPanes).mockImplementation(async () =>
		Object.entries(panes).map(([paneId, panePid]) => ({
			paneId, panePid, startCommand: startCommands[paneId] ?? "", socketPath: TMUX_SOCKET_PATH, serverPid: TMUX_SERVER_PID,
		})) as never);
	vi.mocked(collectProcessInfo).mockImplementation(async () => {
		const tree = new Map<number, number[]>();
		const cmdlines = new Map<number, string>();
		for (const p of procs) {
			tree.set(p.ppid, [...(tree.get(p.ppid) ?? []), p.pid]);
			cmdlines.set(p.pid, p.args);
		}
		return { tree, cmdlines, resources: new Map() };
	});
	// The start signature as the real reader answers it: "" once the process is gone.
	vi.mocked(readAgentProcessSignature).mockImplementation(async (pid) => sig(pid));
	vi.mocked(isSameAgentProcess).mockImplementation(async (signature) => sig(Number(signature.split("@")[0])) === signature);
	vi.mocked(nativeTaskPanesState).mockResolvedValue(null);
});

describe("captureScheduledMessageAuthor — who may own a self-reminder", () => {
	it("records each agent's own process — A, B, and an AI Review agent sessionState never registered", async () => {
		expect(await captureScheduledMessageAuthor(task(), "%1", 103)).toEqual({
			paneId: "%1", sessionId: "conv-a", paneToken: "gen-1", agentProcess: sig(101),
		});
		expect(await captureScheduledMessageAuthor(task(), "%2", 203)).toMatchObject({ paneId: "%2", agentProcess: sig(201) });
		expect(await captureScheduledMessageAuthor(task(), "%3", 303)).toEqual({
			paneId: "%3", sessionId: null, paneToken: "gen-1", agentProcess: sig(301),
		});
	});

	it("captures nothing for a human in a shell split, a CLI claiming a foreign pane, or without a pane, a pid, or a live pane", async () => {
		expect(await captureScheduledMessageAuthor(task(), "%4", 403)).toBeNull();
		expect(await captureScheduledMessageAuthor(task(), "%4", 411)).toBeNull();
		expect(await captureScheduledMessageAuthor(task(), "%4", 421)).toBeNull();
		expect(await captureScheduledMessageAuthor(task(), "%2", 103)).toBeNull();
		expect(await captureScheduledMessageAuthor(task(), null, 103)).toBeNull();
		expect(await captureScheduledMessageAuthor(task(), "%1", null)).toBeNull();
		delete panes["%1"];
		expect(await captureScheduledMessageAuthor(task(), "%1", 103)).toBeNull();
	});
});

describe("liveAgentPaneIds — which panes really run an agent", () => {
	it("tmux: counts recorded panes that exist and run an agent, not a stale record, a shell split, or an exited agent", async () => {
		expect(await liveAgentPaneIds(task())).toEqual(["%1", "%2"]);
		expect(await liveAgentPaneIds(task([pane("%1", "conv-a"), pane("%dead", "conv-x")]))).toEqual(["%1"]);
		expect(await liveAgentPaneIds(task([pane("%dead", "conv-x")]))).toEqual([]);
		agentExits(100);
		expect(await liveAgentPaneIds(task([pane("%1", "conv-a")]))).toEqual([]);
	});
});

describe("resolveScheduledMessageAuthorPane — where the reminder may land", () => {
	const authorOf = async (paneId: string, cli: number, t = task()) => (await captureScheduledMessageAuthor(t, paneId, cli))!;

	it("goes back to agent A, and to the AI Review agent, while each runs", async () => {
		const a = await authorOf("%1", 103);
		expect(await resolveScheduledMessageAuthorPane(task(), a)).toEqual({ ok: true, paneId: "%1" });
		const reviewer = await authorOf("%3", 303);
		expect(await resolveScheduledMessageAuthorPane(task(), reviewer)).toEqual({ ok: true, paneId: "%3" });
	});

	it("refuses once agent A or the AI Review agent exited — even though sessionState still lists A, and with a program in A's leftover shell", async () => {
		const a = await authorOf("%1", 103);
		const reviewer = await authorOf("%3", 303);
		agentExits(100);
		expect(await resolveScheduledMessageAuthorPane(task(), a)).toMatchObject({ ok: false, detail: expect.stringContaining("no longer running") });
		procs.push({ pid: 150, ppid: 100, args: "vim notes.md" });
		expect((await resolveScheduledMessageAuthorPane(task(), a)).ok).toBe(false);
		agentExits(300);
		expect((await resolveScheduledMessageAuthorPane(task(), reviewer)).ok).toBe(false);
	});

	it("refuses a recycled pid: same number, different start time", async () => {
		const a = await authorOf("%1", 103);
		procs.find((p) => p.pid === 101)!.start = "Tue Oct  6 11:00:00 2026";
		expect((await resolveScheduledMessageAuthorPane(task(), a)).ok).toBe(false);
	});

	it("follows A's conversation when it was resumed into a new pane after a tmux restart", async () => {
		const a = await authorOf("%1", 103);
		machine();
		serverToken = "gen-2";
		panes = { "%7": 700, "%8": 800 };
		procs = [
			{ pid: 700, ppid: 50, args: "zsh /tmp/cmd.sh" },
			{ pid: 701, ppid: 700, args: "claude --resume conv-a" },
			{ pid: 800, ppid: 50, args: "zsh /tmp/cmd.sh" },
			{ pid: 801, ppid: 800, args: "claude --resume conv-b" },
		];
		const resumed = task([pane("%8", "conv-b"), pane("%7", "conv-a")]);
		expect(await resolveScheduledMessageAuthorPane(resumed, a)).toEqual({ ok: true, paneId: "%7" });
	});

	it("refuses rather than guess when two panes claim the conversation", async () => {
		const a = await authorOf("%1", 103);
		agentExits(100);
		const res = await resolveScheduledMessageAuthorPane(task([pane("%1", "conv-a"), pane("%2", "conv-a")]), a);
		expect(res).toMatchObject({ ok: false, detail: expect.stringContaining("several panes") });
	});
});

describe("taskMainAgentLiveness — what the keep-alive watchdog may conclude", () => {
	it("proves an exit once the launch script handed the pane to a bare shell, prompt helper or not", async () => {
		agentExits(100);
		expect(await taskMainAgentLiveness(task())).toBe("exited");
		procs.push({ pid: 150, ppid: 100, args: "/Users/me/.cache/gitstatus/gitstatusd-darwin-arm64 -G v1.5.4" });
		expect(await taskMainAgentLiveness(task())).toBe("exited");
	});

	it("is unknown, never exited, while a setup script runs ahead of the agent", async () => {
		procs = procs.filter((p) => p.ppid !== 100);
		procs.find((p) => p.pid === 100)!.args = "/opt/homebrew/bin/zsh /tmp/dev3-task-startup.sh";
		procs.push({ pid: 160, ppid: 100, args: "/opt/homebrew/bin/zsh /tmp/dev3-task-setup.sh" });
		expect(await taskMainAgentLiveness(task())).toBe("unknown");
	});
});

describe("taskLeftWithIdleShells — may a resume replace this live terminal", () => {
	const onlyMainPane = () => { panes = { "%1": 100 }; };

	it("says no while the agent runs", async () => {
		onlyMainPane();
		expect(await taskLeftWithIdleShells(task())).toBe(false);
	});

	it("says no when the shell, or any other pane, runs something", async () => {
		agentExits(100);
		expect(await taskLeftWithIdleShells(task())).toBe(false);
		onlyMainPane();
		procs.push({ pid: 170, ppid: 100, args: "vim notes.md" });
		expect(await taskLeftWithIdleShells(task())).toBe(false);
	});
});

describe("exitedAgentPaneIds — which agent panes are only a shell now", () => {
	it("names nothing it cannot prove: an empty `ps`, an unpinned pane, or Windows", async () => {
		agentExits(200);
		vi.mocked(collectProcessInfo).mockResolvedValueOnce({ tree: new Map(), cmdlines: new Map(), resources: new Map() });
		expect(await exitedAgentPaneIds(task(), ["%2"])).toEqual([]);
		await onWindows(async () => expect(await exitedAgentPaneIds(task(), ["%2"])).toEqual([]));
		vi.mocked(pinTaskPane).mockResolvedValue({ ok: false, reason: "pane-absent", detail: "gone" } as never);
		expect(await exitedAgentPaneIds(task(), ["%2"])).toEqual([]);
	});
});

/** Run `body` as if on Windows, where `pid@start` cannot be read. */
async function onWindows(body: () => Promise<void>): Promise<void> {
	const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
	Object.defineProperty(process, "platform", { value: "win32" });
	try {
		await body();
	} finally {
		Object.defineProperty(process, "platform", platform);
	}
}

describe("captureSenderAgent — the sender a reply must reach, or why there is none", () => {
	it("names the sending agent's process", async () => {
		expect(await captureSenderAgent(task(), "%2", 203)).toEqual({
			ok: true,
			author: { paneId: "%2", sessionId: "conv-b", paneToken: "gen-1", agentProcess: sig(201) },
		});
	});

	it("says no agent sent it when a human typed it in a shell split", async () => {
		for (const cliPid of [403, 411, 421]) {
			expect(await captureSenderAgent(task(), "%4", cliPid)).toMatchObject({ ok: false, reason: "no-agent" });
		}
	});

	describe("an agent started through a wrapper, detached from the CLI's ancestry", () => {
		/** Pane %5: launch script → wrapper (python3); the real agent and the CLI hang under pid 1. */
		function wrapperPane(): void {
			procs.push(
				{ pid: 500, ppid: 50, args: "/bin/bash /tmp/dev3-task-cmd.sh" },
				{ pid: 501, ppid: 500, args: "python3 /opt/claude-wrapper.py" },
				{ pid: 510, ppid: 1, args: "/Users/me/.local/bin/claude --session-id conv-w" },
				{ pid: 520, ppid: 510, args: "/bin/zsh -c dev3 pr watch" },
				{ pid: 521, ppid: 520, args: "/Users/me/.dev3.0/bin/dev3 pr watch" },
			);
			panes["%5"] = 500;
		}
		const evidence = { tmuxEnv: TMUX_ENV, envTaskId: "task-1" };
		const recorded = () => task([pane("%5", "conv-w")]);

		it("says no agent for a shell outside the task claiming the pane: unrelated ancestry, no evidence", async () => {
			wrapperPane();
			expect(await captureSenderAgent(recorded(), "%5", 521)).toMatchObject({ ok: false, reason: "no-agent", detail: expect.stringContaining("outside this task's environment") });
		});

		it("says no agent when $TMUX names another server or socket", async () => {
			wrapperPane();
			for (const tmuxEnv of [`${TMUX_SOCKET_PATH},9999,0`, `/private/tmp/tmux-501/other,${TMUX_SERVER_PID},0`, null, "garbage"]) {
				expect(await captureSenderAgent(recorded(), "%5", 521, { ...evidence, tmuxEnv })).toMatchObject({ ok: false, reason: "no-agent", detail: expect.stringContaining("another tmux server") });
				expect(JSON.stringify(await captureSenderAgent(recorded(), "%5", 521, { ...evidence, tmuxEnv }))).not.toContain("/tmp/tmux-");
			}
		});

		it("says no agent when the CLI's DEV3_TASK_ID is another task's or missing", async () => {
			wrapperPane();
			for (const envTaskId of ["task-2", null]) {
				expect(await captureSenderAgent(recorded(), "%5", 521, { ...evidence, envTaskId })).toMatchObject({ ok: false, reason: "no-agent", detail: expect.stringContaining("outside this task's environment") });
			}
		});

		it("says no agent when the CLI visibly runs under another pane and claims this one", async () => {
			wrapperPane();
			expect(await captureSenderAgent(task([pane("%5", "conv-w"), pane("%1", "conv-a")]), "%5", 103, evidence)).toMatchObject({ ok: false, reason: "no-agent", detail: expect.stringContaining("another pane of this task") });
		});

		describe("native", () => {
			const nativeTask = () => task([pane(null, "conv-n")], { terminalBackend: "native" } as Partial<Task>);
			const nativePane = (paneId: string, shellPid: number) => ({ paneId, sessionId: `s-${paneId}`, hostPid: 90, shellPid, cols: 80, rows: 24, alive: true });
			const strictPanes = (...rows: Array<[string, number]>) =>
				vi.mocked(nativeTaskPaneCommandsStrict).mockResolvedValue({
					kind: "read",
					panes: rows.map(([paneId, shellPid]) => ({ paneId, sessionId: `s-${paneId}`, command: ["bash"], shellPid, alive: true })),
				});
			/** Sibling pane-2: launch script → agent → tool shell → dev3 (pid 603). */
			const siblingPane = () => procs.push(
				{ pid: 600, ppid: 50, args: "/bin/bash /tmp/dev3-task-cmd.sh" },
				{ pid: 601, ppid: 600, args: "/Users/me/.local/bin/claude" },
				{ pid: 602, ppid: 601, args: "/bin/zsh -c dev3 pr watch" },
				{ pid: 603, ppid: 602, args: "/Users/me/.dev3.0/bin/dev3 pr watch" },
			);
			beforeEach(() => {
				wrapperPane();
				siblingPane();
				vi.mocked(nativeTaskPanesState).mockResolvedValue({
					taskId: "task-1", layout: "", activePaneId: "pane-1", panes: [nativePane("pane-1", 500)],
				});
				strictPanes(["pane-1", 500], ["pane-2", 600]);
			});

			it("says no agent for a CLI under sibling pane-2 claiming pane-1, whether or not the tolerant read omits pane-2", async () => {
				expect(await captureSenderAgent(nativeTask(), "pane-1", 603, { envTaskId: "task-1" })).toMatchObject({ ok: false, reason: "no-agent", detail: expect.stringContaining("another pane of this task") });
				vi.mocked(nativeTaskPanesState).mockResolvedValue({
					taskId: "task-1", layout: "", activePaneId: "pane-1", panes: [nativePane("pane-1", 500), nativePane("pane-2", 600)],
				});
				expect(await captureSenderAgent(nativeTask(), "pane-1", 603, { envTaskId: "task-1" })).toMatchObject({ ok: false, reason: "no-agent", detail: expect.stringContaining("another pane of this task") });
			});
		});
	});
});

describe("readPaneAgentIdentity — the agent a pane runs now", () => {
	it("names the NEW agent after a replacement in the same pane, and the old handle is refused", async () => {
		const before = await readPaneAgentIdentity(task(), "%2");
		if (!before.ok) throw new Error("expected agent B to be identified");
		agentExits(200);
		procs.find((p) => p.pid === 200)!.args = "/opt/homebrew/bin/zsh /tmp/dev3-task-cmd.sh";
		procs.push({ pid: 250, ppid: 200, args: "/Users/me/.local/bin/claude", start: "Mon Oct  5 10:00:00 2026" });

		expect(await readPaneAgentIdentity(task(), "%2")).toMatchObject({ ok: true, author: { paneId: "%2", agentProcess: sig(250) } });
		expect(await resolveScheduledMessageAuthorPane(task(), before.author)).toMatchObject({
			ok: false,
			detail: expect.stringContaining("the addressed agent (pane %2"),
		});
	});

	it("is unknown, never no-agent, while a setup script runs or when `ps` fails", async () => {
		procs = procs.filter((p) => p.ppid !== 100);
		procs.find((p) => p.pid === 100)!.args = "/opt/homebrew/bin/zsh /tmp/dev3-task-startup.sh";
		expect(await readPaneAgentIdentity(task(), "%1")).toMatchObject({ ok: false, reason: "unknown" });
		vi.mocked(collectProcessInfo).mockResolvedValue({ tree: new Map(), cmdlines: new Map(), resources: new Map() });
		expect(await readPaneAgentIdentity(task(), "%2")).toMatchObject({ ok: false, reason: "unknown" });
	});
});

describe("a native main agent that restarts keeps its scheduled messages", () => {
	const nativeMain = (conversation = "conv-a") => task([pane(null, conversation)], { terminalBackend: "native" } as Partial<Task>);
	const rootAt = (shellPid: number) =>
		vi.mocked(nativeTaskPanesState).mockResolvedValue({
			taskId: "task-1", layout: "", activePaneId: "pane-1",
			panes: [
				{ paneId: "pane-1", sessionId: "native-s1", hostPid: 90, shellPid, cols: 80, rows: 24, alive: true },
				{ paneId: "pane-2", sessionId: "native-s2", hostPid: 91, shellPid: 200, cols: 80, rows: 24, alive: true },
			],
		});
	/** The terminal is stopped and started again: a new root process, the same registry session id. */
	function restartedAgent(): void {
		procs = procs.filter((p) => ![100, 101, 102, 103].includes(p.pid));
		procs.push(
			{ pid: 150, ppid: 50, args: "/opt/homebrew/bin/zsh /tmp/dev3-task-cmd.sh" },
			{ pid: 151, ppid: 150, args: "/Users/me/.local/bin/claude --resume conv-a" },
		);
		rootAt(150);
	}
	const authorOf = async () => (await captureScheduledMessageAuthor(nativeMain(), "pane-1", 103))!;
	beforeEach(() => rootAt(100));

	it("lands in pane-1 while the original agent runs, and follows the resumed agent of the same conversation", async () => {
		const author = await authorOf();
		expect(await resolveScheduledMessageAuthorPane(nativeMain(), author)).toEqual({ ok: true, paneId: "pane-1" });
		restartedAgent();
		expect(await resolveScheduledMessageAuthorPane(nativeMain(), author)).toEqual({ ok: true, paneId: "pane-1" });
	});

	it("drops it once the agent exited into its shell, even with a program running there", async () => {
		const author = await authorOf();
		agentExits(100);
		procs.push({ pid: 170, ppid: 100, args: "bun test" });
		expect(await resolveScheduledMessageAuthorPane(nativeMain(), author)).toMatchObject({ ok: false });
	});

	it("drops it when only the signature text differs, not the root process", async () => {
		const author = await authorOf();
		procs = procs.filter((p) => ![101, 102, 103].includes(p.pid));
		procs.push({ pid: 111, ppid: 100, args: "/Users/me/.local/bin/claude --resume conv-a", start: "Mon Oct  5 11:00:00 2026" });
		vi.mocked(readAgentProcessSignature).mockImplementation(async (pid) => (pid === 100 ? "100@Mon Oct 5 08:00:00 2026" : sig(pid)));
		expect(await resolveScheduledMessageAuthorPane(nativeMain(), author)).toMatchObject({ ok: false });
	});
});
