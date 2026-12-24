import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
import { PANE_ID_PID_FORMAT, SERVER_IDENTITY_FORMAT, tmux } from "../tmux";
import {
	captureScheduledMessageAuthor,
	captureSenderAgent,
	exitedAgentPaneIds,
	liveAgentPaneIds,
	paneAgentProcess,
	readPaneAgentIdentity,
	resolveScheduledMessageAuthorPane,
	taskLeftWithIdleShells,
	taskMainAgentLiveness,
} from "../scheduled-message-author";
import type { PaneSessionEntry, Task } from "../../shared/types";
import { decodeAgentHandle, encodeAgentHandle } from "../../shared/agent-handle";
import { dev3TaskTempPath } from "../temp-paths";

const TMUX_SOCKET_PATH = "/private/tmp/tmux-501/dev3";
const TMUX_SERVER_PID = 4242;
/** The CLI's own `$TMUX`: the task's server, session 0. */
const TMUX_ENV = `${TMUX_SOCKET_PATH},${TMUX_SERVER_PID},0`;

/** A synthetic machine: processes plus the tmux panes (root pid each) on one server generation. */
type Proc = { pid: number; ppid: number; args: string; start?: string };
let procs: Proc[];

const script = (name: string) => `/bin/bash ${dev3TaskTempPath("task-1", name)}`;
/** Replaces the process table with native pane-1 as dev3 launches it: `run.sh` at `root`, then each of `chain` as the child of the one before. */
const launchedTree = (root: number, ...chain: string[]) => {
	procs = [script("run.sh"), ...chain].map((args, i) => ({ pid: root + i, ppid: i ? root + i - 1 : 50, args }));
	vi.mocked(nativeTaskPanesState).mockResolvedValue({
		taskId: "task-1", layout: "", activePaneId: "pane-1",
		panes: [{ paneId: "pane-1", sessionId: "native-s1", hostPid: 90, shellPid: root, cols: 80, rows: 24, alive: true }],
	});
};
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

/** The agent in `rootPid` exited, then the user typed the agent's command again into the leftover shell. */
function agentRelaunchedByHand(rootPid: number, args: string): void {
	agentExits(rootPid);
	procs.push({ pid: rootPid + 70, ppid: rootPid, args, start: "Mon Oct  5 11:00:00 2026" });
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

	it("captures a native extra agent pane by its shell pid and registry session", async () => {
		vi.mocked(nativeTaskPanesState).mockResolvedValue({
			taskId: "task-1", layout: "", activePaneId: "pane-1",
			panes: [
				{ paneId: "pane-1", sessionId: "native-s1", hostPid: 90, shellPid: 100, cols: 80, rows: 24, alive: true },
				{ paneId: "pane-2", sessionId: "native-s2", hostPid: 91, shellPid: 200, cols: 80, rows: 24, alive: true },
			],
		});
		const native = task([], { terminalBackend: "native" } as Partial<Task>);
		expect(await captureScheduledMessageAuthor(native, "pane-2", 203)).toEqual({
			paneId: "pane-2", sessionId: null, paneToken: "native-s2", agentProcess: sig(201),
		});
		expect(pinTaskPane).not.toHaveBeenCalled();
	});
});

describe("liveAgentPaneIds — which panes really run an agent", () => {
	const nativePanes = (...rows: Array<[string, number, boolean]>) =>
		vi.mocked(nativeTaskPanesState).mockResolvedValue({
			taskId: "task-1", layout: "", activePaneId: "pane-1",
			panes: rows.map(([paneId, shellPid, alive]) => ({ paneId, sessionId: `s-${paneId}`, hostPid: 90, shellPid, cols: 80, rows: 24, alive })),
		});
	const native = (extra: Partial<Task> = {}) => task([pane("pane-1", null)], { terminalBackend: "native", ...extra } as Partial<Task>);

	it("tmux: counts recorded panes that exist and run an agent, not a stale record, a shell split, or an exited agent", async () => {
		expect(await liveAgentPaneIds(task())).toEqual(["%1", "%2"]);
		expect(await liveAgentPaneIds(task([pane("%1", "conv-a"), pane("%dead", "conv-x")]))).toEqual(["%1"]);
		expect(await liveAgentPaneIds(task([pane("%dead", "conv-x")]))).toEqual([]);
		agentExits(100);
		expect(await liveAgentPaneIds(task([pane("%1", "conv-a")]))).toEqual([]);
	});

	it("tmux: a shell running a foreground program is not an agent, alone or beside one", async () => {
		procs.push({ pid: 600, ppid: 50, args: "-zsh" }, { pid: 601, ppid: 600, args: "tail -f /tmp/dev-server.log" });
		panes["%6"] = 600;

		expect(await liveAgentPaneIds(task([pane("%6", null)]))).toEqual([]);
		expect(await liveAgentPaneIds(task([pane("%1", "conv-a"), pane("%6", null)]))).toEqual(["%1"]);
	});

	it("native: a split's own shell (`$SHELL`, no argv) running a program is not an agent beside a real one", async () => {
		procs.push({ pid: 600, ppid: 50, args: "/bin/zsh" }, { pid: 601, ppid: 600, args: "bun test" });
		nativePanes(["pane-1", 100, true], ["pane-2", 600, true]);
		expect(await liveAgentPaneIds(native())).toEqual(["pane-1"]);
	});

	it.each([
		["the setup hand-over", ["cmd.sh"]],
		["the missing-binary retry", ["cmd.sh", "original-cmd.sh"]],
	])("native: finds the agent under dev3's nested launch scripts (%s)", async (_case, scripts) => {
		launchedTree(600, ...scripts.map(script), "claude");
		expect(await liveAgentPaneIds(native())).toEqual(["pane-1"]);
		expect(await taskMainAgentLiveness(native())).toBe("alive");
	});

	it.each([
		["claude", "claude"],
		["codex", "node /x/codex"],
	])("native: counts %s started again by hand in the shell under the launch script", async (agentCmd, args) => {
		launchedTree(600, "/bin/zsh", args);
		const restarted = task([{ ...pane("pane-1", "conv-a"), agentCmd }], { terminalBackend: "native" } as Partial<Task>);
		expect(await liveAgentPaneIds(restarted)).toEqual(["pane-1"]);
		expect(await taskMainAgentLiveness(restarted)).toBe("alive");
		// Its conversation may be a new one: the recorded session must not be claimed for it.
		expect(await readPaneAgentIdentity(restarted, "pane-1")).toMatchObject({ ok: false, reason: "unknown" });
		expect(await paneAgentProcess(restarted, "pane-1")).toBeNull();
	});

	it("native: counts the agent started again by hand after a setup script and a missing-binary retry", async () => {
		launchedTree(600, script("cmd.sh"), "/bin/zsh", "claude");
		expect(await liveAgentPaneIds(native())).toEqual(["pane-1"]);
		launchedTree(600, script("cmd.sh"), "/bin/zsh", "vim notes.txt");
		expect(await liveAgentPaneIds(native())).toEqual([]);
	});

	it.each([
		["the shell an exited agent left, running a program", () => ["/bin/zsh", "vim notes.txt"]],
		["the shell under the launch script alone", () => ["/bin/zsh"]],
		["a wrapper started again there that has no agent yet", () => ["/bin/zsh", "/bin/bash /x/claude"]],
		["a setup script", () => [script("startup.sh"), script("setup.sh"), "bun install"]],
	])("native: does not look through %s", async (_case, chain) => {
		launchedTree(600, ...chain());
		expect(await liveAgentPaneIds(native())).toEqual([]);
		expect(await taskMainAgentLiveness(native())).toBe("unknown");
		expect(await exitedAgentPaneIds(native(), ["pane-1"])).toEqual([]);
		expect(await readPaneAgentIdentity(native(), "pane-1")).toMatchObject({ ok: false, reason: "unknown" });
		expect(await paneAgentProcess(native(), "pane-1")).toBeNull();
	});

	it("tmux: the agent started again by hand in the leftover shell counts", async () => {
		agentRelaunchedByHand(100, "claude");
		expect(await liveAgentPaneIds(task([pane("%1", "conv-a")]))).toEqual(["%1"]);
	});

	describe("tmux: an entry with no pane id yet is answered from the panes the task launched", () => {
		const startedBy = (script: string) => `'/bin/bash' '${dev3TaskTempPath("task-1", script)}'`;
		const unrecorded = () => task([pane(null, "conv-a")]);

		beforeEach(() => {
			// %1 and %2 are main-script panes; %3 (AI Review) and %4 (shell split) keep their own commands.
			startCommands = { "%1": startedBy("cmd.sh"), "%2": startedBy("run.sh"), "%3": "bash /tmp/dev3-task-1-column-agent.sh" };
		});

		it("returns every live main-script pane, skipping the AI Review agent and the shell split", async () => {
			expect(await liveAgentPaneIds(unrecorded())).toEqual(["%1", "%2"]);
			delete panes["%2"];
			expect(await liveAgentPaneIds(unrecorded())).toEqual(["%1"]);
		});

		it("is unknown with no launched pane — even beside the AI Review or a recorded extra agent — unless the entry is parked", async () => {
			delete panes["%1"];
			delete panes["%2"];
			expect(await liveAgentPaneIds(unrecorded())).toBeNull();
			expect(await liveAgentPaneIds(task([pane(null, "conv-a"), pane("%3", null)]))).toBeNull();
			expect(await liveAgentPaneIds(task([{ ...pane(null, "conv-a"), parked: true }, pane("%3", null)]))).toEqual(["%3"]);
		});

		it("does not count the dev server viewer pane that attaches to the nested session", async () => {
			delete panes["%2"];
			procs.push(
				{ pid: 600, ppid: 50, args: "bash -c trap 'exit' TERM; while true; do tmux attach-session -t dev3-dev-task-1; done" },
				{ pid: 601, ppid: 600, args: "tmux -L dev3 attach-session -t dev3-dev-task-1" },
			);
			panes["%6"] = 600;
			startCommands["%6"] = "bash -c 'trap exit TERM; while true; do tmux attach-session -t dev3-dev-task-1; done'";

			expect(await liveAgentPaneIds(unrecorded())).toEqual(["%1"]);
		});

		it("does not count a parallel setup pane whose launch script runs only the setup shell", async () => {
			delete panes["%1"];
			delete panes["%2"];
			procs.push({ pid: 600, ppid: 50, args: "/bin/bash /tmp/dev3-task-1-run.sh" }, { pid: 601, ppid: 600, args: "/bin/bash /tmp/dev3-task-1-startup.sh" });
			panes["%6"] = 600;
			startCommands["%6"] = startedBy("run.sh");

			expect(await liveAgentPaneIds(unrecorded())).toEqual([]);
		});

		it("keeps the recorded panes that have an id", async () => {
			delete panes["%2"];
			expect(await liveAgentPaneIds(task([pane(null, "conv-a"), pane("%3", null)]))).toEqual(["%3", "%1"]);
		});

		it("is unknown when the session's panes cannot be listed", async () => {
			vi.mocked(tmux.listPanes).mockRejectedValue(new Error("no server"));
			expect(await liveAgentPaneIds(unrecorded())).toBeNull();
		});
	});

	it("native: counts unrecorded extra agent panes, skips dead panes, and needs no pane-1 name", async () => {
		nativePanes(["pane-1", 100, true], ["pane-2", 200, true]);
		expect(await liveAgentPaneIds(native())).toEqual(["pane-1", "pane-2"]);
		nativePanes(["pane-1", 100, false], ["pane-2", 200, true]);
		expect(await liveAgentPaneIds(native())).toEqual(["pane-2"]);
		procs.push({ pid: 500, ppid: 50, args: "-zsh" }); // an idle shell split
		nativePanes(["pane-1", 500, true], ["pane-3", 200, true]);
		expect(await liveAgentPaneIds(native())).toEqual(["pane-3"]);
	});

	it("is unknown when the process table cannot be read", async () => {
		vi.mocked(collectProcessInfo).mockResolvedValue({ tree: new Map(), cmdlines: new Map(), resources: new Map() });
		expect(await liveAgentPaneIds(task())).toBeNull();
	});

	describe("on Windows, which has no process table", () => {
		const realPlatform = Object.getOwnPropertyDescriptor(process, "platform");
		beforeEach(() => Object.defineProperty(process, "platform", { value: "win32", configurable: true }));
		afterEach(() => { if (realPlatform) Object.defineProperty(process, "platform", realPlatform); });

		it("a lone coordinator pane is the agent; anything more is unknown rather than guessed", async () => {
			nativePanes(["pane-1", 100, true]);
			expect(await liveAgentPaneIds(native())).toEqual(["pane-1"]);
			nativePanes(["pane-1", 100, true], ["pane-2", 200, true]);
			expect(await liveAgentPaneIds(native())).toBeNull();
		});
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

	it("refuses, never relocates, while A still runs but its pane cannot be read — even through a handle", async () => {
		const a = decodeAgentHandle(encodeAgentHandle(await authorOf("%1", 103)))!;
		// A's process 101 is alive; its pane left the task session. %7 runs an agent on A's conversation.
		delete panes["%1"];
		panes["%7"] = 700;
		procs.push({ pid: 700, ppid: 50, args: "/opt/homebrew/bin/zsh /tmp/dev3-task-cmd.sh" }, { pid: 701, ppid: 700, args: "/Users/me/.local/bin/claude --resume conv-a" });
		const t = task([pane("%2", "conv-b"), pane("%7", "conv-a")]);
		expect(await resolveScheduledMessageAuthorPane(t, a)).toMatchObject({ ok: false, detail: expect.stringContaining("no longer running") });
		// Once A's process is really gone, the same handle follows the conversation to %7, as #2062 did.
		procs = procs.filter((p) => p.pid !== 101 && p.ppid !== 101);
		expect(await resolveScheduledMessageAuthorPane(t, a)).toEqual({ ok: true, paneId: "%7" });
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

	it("refuses a resumed pane whose agent exited too — bare shell, a dev server in it, or the agent started again by hand", async () => {
		const a = await authorOf("%1", 103);
		serverToken = "gen-2";
		panes = { "%7": 700 };
		const leftovers: Record<string, Proc[]> = {
			"bare shell": [{ pid: 700, ppid: 50, args: "-zsh" }],
			"dev server in -zsh": [{ pid: 700, ppid: 50, args: "-zsh" }, { pid: 701, ppid: 700, args: "bun run dev" }],
			"dev server in /bin/ash": [{ pid: 700, ppid: 50, args: "/bin/ash" }, { pid: 701, ppid: 700, args: "bun run dev" }],
			"agent by hand": [{ pid: 700, ppid: 50, args: "-zsh" }, { pid: 701, ppid: 700, args: "claude --resume conv-a" }],
		};
		for (const [label, tree] of Object.entries(leftovers)) {
			procs = tree;
			expect((await resolveScheduledMessageAuthorPane(task([pane("%7", "conv-a")]), a)).ok, label).toBe(false);
		}
	});

	it("refuses the reviewer after a restart: it has no conversation id to follow", async () => {
		const reviewer = await authorOf("%3", 303);
		serverToken = "gen-2";
		procs = procs.filter((p) => p.pid < 300 || p.pid >= 400);
		procs.push({ pid: 301, ppid: 300, args: "node /usr/local/bin/codex", start: "Tue Oct  6 11:00:00 2026" });
		expect((await resolveScheduledMessageAuthorPane(task(), reviewer)).ok).toBe(false);
	});

	it("refuses rather than guess when two panes claim the conversation", async () => {
		const a = await authorOf("%1", 103);
		agentExits(100);
		const res = await resolveScheduledMessageAuthorPane(task([pane("%1", "conv-a"), pane("%2", "conv-a")]), a);
		expect(res).toMatchObject({ ok: false, detail: expect.stringContaining("several panes") });
	});

	it("refuses a native main agent started again by hand under the launch script, on the same root or a new one", async () => {
		const native = task([pane("pane-1", "conv-a")], { terminalBackend: "native" } as Partial<Task>);
		launchedTree(600, "claude", "/bin/zsh -c dev3 message", "/Users/me/.dev3.0/bin/dev3 message");
		const author = await authorOf("pane-1", 603, native);
		for (const root of [600, 700]) {
			launchedTree(root, "/bin/zsh", "claude --resume conv-a");
			for (const p of procs.slice(1)) p.start = "Tue Oct  6 11:00:00 2026"; // new processes, whatever their pids
			expect(await liveAgentPaneIds(native), String(root)).toEqual(["pane-1"]);
			expect((await resolveScheduledMessageAuthorPane(native, author)).ok, String(root)).toBe(false);
		}
	});

	it("goes back to a native extra agent while it runs, and refuses once its pane was recreated", async () => {
		const state = (shellPid: number, sessionId: string) => ({
			taskId: "task-1", layout: "", activePaneId: "pane-1",
			panes: [{ paneId: "pane-2", sessionId, hostPid: 91, shellPid, cols: 80, rows: 24, alive: true }],
		});
		vi.mocked(nativeTaskPanesState).mockResolvedValue(state(200, "native-s2"));
		const native = task([], { terminalBackend: "native" } as Partial<Task>);
		const b = await authorOf("pane-2", 203, native);
		expect(await resolveScheduledMessageAuthorPane(native, b)).toEqual({ ok: true, paneId: "pane-2" });
		agentExits(200);
		expect((await resolveScheduledMessageAuthorPane(native, b)).ok).toBe(false);
	});
});

describe("taskMainAgentLiveness — what the keep-alive watchdog may conclude", () => {
	it("sees the main agent running", async () => {
		expect(await taskMainAgentLiveness(task())).toBe("alive");
	});

	it("proves an exit once the launch script handed the pane to a bare shell, prompt helper or not", async () => {
		agentExits(100);
		expect(await taskMainAgentLiveness(task())).toBe("exited");
		procs.push({ pid: 150, ppid: 100, args: "/Users/me/.cache/gitstatus/gitstatusd-darwin-arm64 -G v1.5.4" });
		expect(await taskMainAgentLiveness(task())).toBe("exited");
	});

	it("sees the main agent alive when the user started it again by hand in the leftover shell", async () => {
		agentRelaunchedByHand(100, "/Users/me/.local/bin/claude --resume conv-a");
		expect(await taskMainAgentLiveness(task())).toBe("alive");
	});

	it("is unknown, never exited, while a setup script runs ahead of the agent", async () => {
		procs = procs.filter((p) => p.ppid !== 100);
		procs.find((p) => p.pid === 100)!.args = "/opt/homebrew/bin/zsh /tmp/dev3-task-startup.sh";
		procs.push({ pid: 160, ppid: 100, args: "/opt/homebrew/bin/zsh /tmp/dev3-task-setup.sh" });
		expect(await taskMainAgentLiveness(task())).toBe("unknown");
	});

	it("is unknown when `ps` fails (an empty table), tmux cannot pin the pane, or no pane id is stored", async () => {
		vi.mocked(collectProcessInfo).mockResolvedValueOnce({ tree: new Map(), cmdlines: new Map(), resources: new Map() });
		expect(await taskMainAgentLiveness(task())).toBe("unknown");
		vi.mocked(pinTaskPane).mockResolvedValue({ ok: false, reason: "pane-absent", detail: "gone" } as never);
		expect(await taskMainAgentLiveness(task())).toBe("unknown");
		expect(await taskMainAgentLiveness(task([pane(null, "conv-a")]))).toBe("unknown");
	});

	it("is unknown on the native backend, whose main agent is recorded without a pane id", async () => {
		vi.mocked(nativeTaskPanesState).mockResolvedValue({
			taskId: "task-1", layout: "", activePaneId: "pane-1",
			panes: [{ paneId: "pane-1", sessionId: "s-1", hostPid: 90, shellPid: 100, cols: 80, rows: 24, alive: true }],
		});
		agentExits(100);
		expect(await taskMainAgentLiveness(task([pane(null, "conv-a")], { terminalBackend: "native" } as Partial<Task>))).toBe("unknown");
	});

	it("is unknown on Windows, which has no `ps` to read the process table from", async () => {
		const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
		Object.defineProperty(process, "platform", { value: "win32" });
		try {
			agentExits(100);
			expect(await taskMainAgentLiveness(task())).toBe("unknown");
		} finally {
			Object.defineProperty(process, "platform", platform);
		}
	});
});

describe("taskLeftWithIdleShells — may a resume replace this live terminal", () => {
	const onlyMainPane = () => { panes = { "%1": 100 }; };

	it("says yes to the shell a dead agent left, prompt helpers included", async () => {
		onlyMainPane();
		agentExits(100);
		expect(await taskLeftWithIdleShells(task())).toBe(true);
		procs.push({ pid: 150, ppid: 100, args: "/Users/me/.cache/gitstatus/gitstatusd-darwin-arm64 -G v1.5.4" });
		expect(await taskLeftWithIdleShells(task())).toBe(true);
	});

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
	it("names a pane whose agent exited, not a running agent or one started again by hand", async () => {
		agentExits(200);
		expect(await exitedAgentPaneIds(task(), ["%1", "%2"])).toEqual(["%2"]);
		procs.push({ pid: 270, ppid: 200, args: "/Users/me/.local/bin/claude --resume conv-b" });
		expect(await exitedAgentPaneIds(task(), ["%1", "%2"])).toEqual([]);
	});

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

		it("finds the agent running in the recorded pane, given the evidence", async () => {
			wrapperPane();
			expect(await captureSenderAgent(recorded(), "%5", 521, { generation: true, ...evidence })).toEqual({
				ok: true,
				author: { paneId: "%5", sessionId: "conv-w", paneToken: "gen-1", agentProcess: sig(501) },
			});
		});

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

		it("says no agent for a pid that is not in the process table", async () => {
			wrapperPane();
			expect(await captureSenderAgent(recorded(), "%5", 999, evidence)).toMatchObject({ ok: false, reason: "no-agent", detail: expect.stringContaining("no longer running") });
		});

		it("says the server could not be read — not another server — when tmux fails or lacks the identity formats", async () => {
			wrapperPane();
			vi.mocked(tmux.listPanes).mockImplementation(async (format) => {
				if (format === SERVER_IDENTITY_FORMAT) throw new Error("no server");
				return Object.entries(panes).map(([paneId, panePid]) => ({ paneId, panePid })) as never;
			});
			expect(await captureSenderAgent(recorded(), "%5", 521, evidence)).toMatchObject({ ok: false, reason: "no-agent", detail: expect.stringContaining("tmux server could not be read") });
			vi.mocked(tmux.listPanes).mockImplementation(async (format) => {
				if (format === SERVER_IDENTITY_FORMAT) return [{ socketPath: "", serverPid: Number.NaN }] as never;
				return Object.entries(panes).map(([paneId, panePid]) => ({ paneId, panePid })) as never;
			});
			expect(await captureSenderAgent(recorded(), "%5", 521, evidence)).toMatchObject({ ok: false, reason: "no-agent", detail: expect.stringContaining("tmux server could not be read") });
		});

		it("says no agent when the CLI visibly runs under another pane and claims this one", async () => {
			wrapperPane();
			expect(await captureSenderAgent(task([pane("%5", "conv-w"), pane("%1", "conv-a")]), "%5", 103, evidence)).toMatchObject({ ok: false, reason: "no-agent", detail: expect.stringContaining("another pane of this task") });
		});

		it("says no agent when the panes cannot be listed to rule out another pane", async () => {
			wrapperPane();
			let paneListings = 0; // the first one finds the sender's pane root; the second is the other-pane check
			vi.mocked(tmux.listPanes).mockImplementation(async (format) => {
				if (format === SERVER_IDENTITY_FORMAT) return [{ socketPath: TMUX_SOCKET_PATH, serverPid: TMUX_SERVER_PID }] as never;
				if (format === PANE_ID_PID_FORMAT && ++paneListings > 1) throw new Error("no server");
				return [{ paneId: "%5", panePid: 500 }] as never;
			});
			expect(await captureSenderAgent(recorded(), "%5", 521, evidence)).toMatchObject({ ok: false, reason: "no-agent", detail: expect.stringContaining("panes could not be read") });
		});

		it("says no agent for a pane nobody recorded", async () => {
			wrapperPane();
			expect(await captureSenderAgent(task([pane("%1", "conv-a")]), "%5", 521, evidence)).toMatchObject({ ok: false, reason: "no-agent", detail: expect.stringContaining("no agent process runs dev3 here") });
		});

		it("says no agent for a shell split, recorded or not", async () => {
			expect(await captureSenderAgent(task([pane("%1", "conv-a")]), "%4", 421, evidence)).toMatchObject({ ok: false, reason: "no-agent", detail: expect.stringContaining("no agent process runs dev3 here") });
			expect(await captureSenderAgent(task([pane("%4", "conv-x")]), "%4", 421, evidence)).toMatchObject({ ok: false, reason: "no-agent", detail: expect.stringContaining("no agent process runs dev3 here") });
		});

		it("says no agent when the recorded pane's agent has exited", async () => {
			wrapperPane();
			procs = procs.filter((p) => p.pid !== 501);
			procs.find((p) => p.pid === 500)!.args = "-zsh";
			expect(await captureSenderAgent(recorded(), "%5", 521, evidence)).toMatchObject({ ok: false, reason: "no-agent", detail: expect.stringContaining("no agent process runs dev3 here") });
		});

		it("says it cannot tell, not no agent, while the pane's agent has not started yet", async () => {
			wrapperPane();
			procs = procs.filter((p) => p.pid !== 501);
			expect(await captureSenderAgent(recorded(), "%5", 521, evidence)).toMatchObject({ ok: false, reason: "unknown" });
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

			it("finds the agent of pane-1 only when the CLI's DEV3_TASK_ID is this task's", async () => {
				expect(await captureSenderAgent(nativeTask(), "pane-1", 521, { envTaskId: "task-1" })).toMatchObject({ ok: true, author: { paneId: "pane-1", agentProcess: sig(501) } });
				expect(await captureSenderAgent(nativeTask(), "pane-1", 521, { envTaskId: "task-2" })).toMatchObject({ ok: false, reason: "no-agent", detail: expect.stringContaining("outside this task's environment") });
			});

			it("says no agent for a CLI under sibling pane-2 claiming pane-1, whether or not the tolerant read omits pane-2", async () => {
				expect(await captureSenderAgent(nativeTask(), "pane-1", 603, { envTaskId: "task-1" })).toMatchObject({ ok: false, reason: "no-agent", detail: expect.stringContaining("another pane of this task") });
				vi.mocked(nativeTaskPanesState).mockResolvedValue({
					taskId: "task-1", layout: "", activePaneId: "pane-1", panes: [nativePane("pane-1", 500), nativePane("pane-2", 600)],
				});
				expect(await captureSenderAgent(nativeTask(), "pane-1", 603, { envTaskId: "task-1" })).toMatchObject({ ok: false, reason: "no-agent", detail: expect.stringContaining("another pane of this task") });
			});

			it("says no agent when the strict pane read finds no pane set, cannot read it, or omits the claimed pane", async () => {
				const nativeCall = () => captureSenderAgent(nativeTask(), "pane-1", 521, { envTaskId: "task-1" });
				vi.mocked(nativeTaskPaneCommandsStrict).mockResolvedValue({ kind: "absent" });
				expect(await nativeCall()).toMatchObject({ ok: false, reason: "no-agent", detail: expect.stringContaining("panes could not be read") });
				vi.mocked(nativeTaskPaneCommandsStrict).mockRejectedValue(new Error("coordinator record unreadable"));
				expect(await nativeCall()).toMatchObject({ ok: false, reason: "no-agent", detail: expect.stringContaining("panes could not be read") });
				strictPanes(["pane-2", 600]);
				expect(await nativeCall()).toMatchObject({ ok: false, reason: "no-agent", detail: expect.stringContaining("panes could not be read") });
			});
		});
	});

	it("says no agent outside a task pane, and cannot tell when the pane is not there", async () => {
		expect(await captureSenderAgent(task(), null, 103)).toMatchObject({
			ok: false,
			reason: "no-agent",
			detail: expect.stringContaining("not run from a task terminal pane"),
		});
		delete panes["%1"];
		expect(await captureSenderAgent(task(), "%1", 103)).toMatchObject({ ok: false, reason: "unknown" });
	});

	it("is unsupported on Windows, and says so instead of guessing — sender, pane identity, and delivery alike", async () => {
		const author = { paneId: "%1", sessionId: "conv-a", paneToken: "gen-1", agentProcess: sig(101) };
		await onWindows(async () => {
			expect(await captureSenderAgent(task(), "%1", 103)).toEqual({
				ok: false,
				reason: "unsupported",
				detail: "agent identity cannot be verified on Windows yet",
			});
			expect(await readPaneAgentIdentity(task(), "%1")).toMatchObject({ ok: false, reason: "unsupported" });
			expect(await resolveScheduledMessageAuthorPane(task(), author)).toEqual({
				ok: false,
				detail: "agent identity cannot be verified on Windows yet; not sent to another pane",
			});
		});
		expect(collectProcessInfo).not.toHaveBeenCalled();
	});
});

describe("readPaneAgentIdentity — the agent a pane runs now", () => {
	it("names the agent in each agent pane, the unregistered reviewer included", async () => {
		expect(await readPaneAgentIdentity(task(), "%1")).toMatchObject({ ok: true, author: { paneId: "%1", agentProcess: sig(101) } });
		expect(await readPaneAgentIdentity(task(), "%3")).toMatchObject({ ok: true, author: { paneId: "%3", sessionId: null, agentProcess: sig(301) } });
	});

	it("proves the agent exited once its pane is the bare shell the script hands over to", async () => {
		agentExits(100);
		expect(await readPaneAgentIdentity(task(), "%1")).toMatchObject({ ok: false, reason: "no-agent", detail: expect.stringContaining("has exited") });
	});

	it("names an agent the user started again by hand in the leftover shell, directly or through its script runtime (`node …/codex`)", async () => {
		agentRelaunchedByHand(100, "claude");
		expect(await readPaneAgentIdentity(task(), "%1")).toMatchObject({ ok: true, author: { paneId: "%1", agentProcess: sig(170) } });
		machine();
		const codexTask = task([{ ...pane("%1", null), agentCmd: "/usr/local/bin/codex" }]);
		agentRelaunchedByHand(100, "node /usr/local/bin/codex resume");
		expect(await readPaneAgentIdentity(codexTask, "%1")).toMatchObject({ ok: true, author: { agentProcess: sig(170) } });
	});

	it("still proves the exit when the leftover shell runs some other program, even one naming the agent", async () => {
		for (const args of ["vim notes.md", "less claude", "codex"]) {
			machine();
			agentRelaunchedByHand(100, args);
			expect(await readPaneAgentIdentity(task(), "%1")).toMatchObject({ ok: false, reason: "no-agent" });
			expect(await taskMainAgentLiveness(task())).toBe("exited");
		}
	});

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

describe("an agent started through a wrapper script that does not `exec` it", () => {
	const WRAPPER = "/Users/me/bin/claude-wrapper";
	const wrapped = (paneId: string, conversation: string): PaneSessionEntry => ({ ...pane(paneId, conversation), agentCmd: WRAPPER });
	const wrapperTask = () => task([wrapped("%1", "conv-a"), { ...wrapped("%2", "conv-b"), main: false }]);

	/** `launch script → bash <wrapper> → claude`: the wrapper's shell is the launch script's only child. */
	function wrapAgent(rootPid: number, conversation: string): void {
		const agent = procs.find((p) => p.ppid === rootPid)!;
		procs.push({ pid: rootPid + 50, ppid: rootPid, args: `/bin/bash ${WRAPPER} --session-id ${conversation}` });
		agent.ppid = rootPid + 50;
	}

	beforeEach(() => {
		wrapAgent(100, "conv-a");
		wrapAgent(200, "conv-b");
	});

	it("names the agent behind the wrapper, in the main pane and in an extra one", async () => {
		expect(await readPaneAgentIdentity(wrapperTask(), "%1")).toMatchObject({ ok: true, author: { paneId: "%1", sessionId: "conv-a", agentProcess: sig(101) } });
		expect(await readPaneAgentIdentity(wrapperTask(), "%2")).toMatchObject({ ok: true, author: { paneId: "%2", sessionId: "conv-b", agentProcess: sig(201) } });
	});

	it("counts both panes as running an agent, and the main agent as alive", async () => {
		expect(await liveAgentPaneIds(wrapperTask())).toEqual(["%1", "%2"]);
		expect(await taskMainAgentLiveness(wrapperTask())).toBe("alive");
	});

	it("looks through nested shells the wrapper starts, up to the agent", async () => {
		procs.push({ pid: 160, ppid: 150, args: "bash -c exec-later" });
		procs.find((p) => p.pid === 101)!.ppid = 160;
		expect(await readPaneAgentIdentity(wrapperTask(), "%1")).toMatchObject({ ok: true, author: { agentProcess: sig(101) } });
	});

	it("is unknown while the wrapper runs but has not started the agent yet", async () => {
		procs = procs.filter((p) => p.pid !== 101 && p.ppid !== 101 && p.ppid !== 102);
		expect(await readPaneAgentIdentity(wrapperTask(), "%1")).toMatchObject({ ok: false, reason: "unknown" });
		expect(await taskMainAgentLiveness(wrapperTask())).toBe("unknown");
	});

	it("never looks through a shell child that runs something else, such as a setup script", async () => {
		procs.find((p) => p.pid === 150)!.args = "/bin/bash /tmp/dev3-task-setup.sh";
		expect(await readPaneAgentIdentity(wrapperTask(), "%1")).toMatchObject({ ok: false, reason: "unknown" });
		expect(await liveAgentPaneIds(wrapperTask())).toEqual(["%2"]);
	});

	it("is unknown, never exited, while a wrapper started again by hand has not started its agent yet", async () => {
		agentExits(100);
		procs.push({ pid: 170, ppid: 100, args: `bash ${WRAPPER} --resume conv-a` });
		expect(await readPaneAgentIdentity(wrapperTask(), "%1")).toMatchObject({ ok: false, reason: "unknown" });
		expect(await taskMainAgentLiveness(wrapperTask())).toBe("unknown");
		expect(await liveAgentPaneIds(wrapperTask())).toEqual(["%2"]);
	});

	it("names the agent when the user starts the wrapper again by hand in the leftover shell", async () => {
		agentExits(100);
		expect(await readPaneAgentIdentity(wrapperTask(), "%1")).toMatchObject({ ok: false, reason: "no-agent" });
		procs.push({ pid: 170, ppid: 100, args: `bash ${WRAPPER} --resume conv-a` });
		procs.push({ pid: 171, ppid: 170, args: "/Users/me/.local/bin/claude --resume conv-a" });
		expect(await readPaneAgentIdentity(wrapperTask(), "%1")).toMatchObject({ ok: true, author: { agentProcess: sig(171) } });
		expect(await taskMainAgentLiveness(wrapperTask())).toBe("alive");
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

	it("records the conversation and the root process generation of the main agent", async () => {
		expect(await authorOf()).toEqual({
			paneId: "pane-1", sessionId: "conv-a", paneToken: "native-s1", agentProcess: sig(101), paneGeneration: sig(100),
		});
	});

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

	it("drops it when the resumed agent exited too and a program runs in the shell it left", async () => {
		const author = await authorOf();
		restartedAgent();
		agentExits(150);
		procs.push({ pid: 170, ppid: 150, args: "bun run dev" });
		expect(await resolveScheduledMessageAuthorPane(nativeMain(), author)).toMatchObject({ ok: false });
	});

	it("drops it after a restart into a parked shell, Start Fresh, a legacy record without generation, or no agent yet", async () => {
		const author = await authorOf();
		const { paneGeneration: _unused, ...legacy } = author;
		restartedAgent();
		const parked = task([{ ...pane(null, "conv-a"), parked: true }], { terminalBackend: "native" } as Partial<Task>);
		expect(await resolveScheduledMessageAuthorPane(parked, author), "parked").toMatchObject({ ok: false });
		expect(await resolveScheduledMessageAuthorPane(nativeMain("conv-b"), author), "start fresh").toMatchObject({ ok: false });
		expect(await resolveScheduledMessageAuthorPane(nativeMain(), legacy), "legacy").toMatchObject({ ok: false });
		procs = procs.filter((p) => p.pid !== 151);
		expect(await resolveScheduledMessageAuthorPane(nativeMain(), author), "no agent yet").toMatchObject({ ok: false });
	});

	it("names the main agent the user starts again by hand in pane-1's leftover shell, as on tmux", async () => {
		agentRelaunchedByHand(100, "/Users/me/.local/bin/claude --resume conv-a");
		expect(await readPaneAgentIdentity(nativeMain(), "pane-1")).toMatchObject({ ok: true, author: { paneId: "pane-1", sessionId: "conv-a", agentProcess: sig(170) } });
		expect(await liveAgentPaneIds(nativeMain())).toContain("pane-1");
	});

	it("drops it when only the signature text differs, not the root process", async () => {
		const author = await authorOf();
		procs = procs.filter((p) => ![101, 102, 103].includes(p.pid));
		procs.push({ pid: 111, ppid: 100, args: "/Users/me/.local/bin/claude --resume conv-a", start: "Mon Oct  5 11:00:00 2026" });
		vi.mocked(readAgentProcessSignature).mockImplementation(async (pid) => (pid === 100 ? "100@Mon Oct 5 08:00:00 2026" : sig(pid)));
		expect(await resolveScheduledMessageAuthorPane(nativeMain(), author)).toMatchObject({ ok: false });
	});

	it("reads the generation only where it is stored or compared", async () => {
		const sender = await captureSenderAgent(nativeMain(), "pane-1", 103);
		expect(sender.ok && sender.author).not.toHaveProperty("paneGeneration");
		const listed = await readPaneAgentIdentity(nativeMain(), "pane-1");
		expect(listed.ok && listed.author).not.toHaveProperty("paneGeneration");
		const held = await readPaneAgentIdentity(nativeMain(), "pane-1", { generation: true });
		expect(held.ok && held.author).toHaveProperty("paneGeneration", sig(100));
	});

	it("never rebinds an extra pane", async () => {
		const extra = (await captureScheduledMessageAuthor(nativeMain(), "pane-2", 203))!;
		expect(extra).not.toHaveProperty("paneGeneration");
		procs = procs.filter((p) => ![200, 201, 202, 203].includes(p.pid));
		procs.push({ pid: 250, ppid: 50, args: "/opt/homebrew/bin/zsh /tmp/dev3-task-cmd.sh" }, { pid: 251, ppid: 250, args: "claude" });
		expect(await resolveScheduledMessageAuthorPane(nativeMain(), extra)).toMatchObject({ ok: false });
	});

	it("is unsupported on Windows, before any probe", async () => {
		const author = await authorOf();
		restartedAgent();
		const realPlatform = Object.getOwnPropertyDescriptor(process, "platform")!;
		Object.defineProperty(process, "platform", { value: "win32", configurable: true });
		try {
			expect(await resolveScheduledMessageAuthorPane(nativeMain(), author)).toMatchObject({ ok: false });
		} finally {
			Object.defineProperty(process, "platform", realPlatform);
		}
	});
});
