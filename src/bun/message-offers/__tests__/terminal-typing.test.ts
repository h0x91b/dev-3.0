/** The user's click typed into a synthetic terminal: the real guards and pane seam over a fake tmux. No tmux, no agent. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, ScheduledMessageAuthor, Task } from "../../../shared/types";
import { useAutoClock } from "../../../../test-auto-clock";

const home = vi.hoisted(() => ({ dir: "" }));
const tmux = vi.hoisted(() => ({ observePane: vi.fn(), capturePane: vi.fn(), sendKeysGuarded: vi.fn() }));
const nativePane = vi.hoisted(() => ({ writes: [] as string[], role: "writer", owner: "local" }));
vi.mock("../../paths", async (original) => ({ ...(await original<object>()), get DEV3_HOME() { return home.dir; } }));
vi.mock("../../project-storage-live", () => ({ liveStorage: (project: unknown) => project }));
vi.mock("../../data", () => ({ getProject: vi.fn(async () => project), getTask: vi.fn(async (_project, id: string) => structuredClone(tasks.find((task) => task.id === id))) }));
vi.mock("../../harness-visibility", () => ({ isOwnHarnessEnabled: () => true }));
vi.mock("../../agents", () => ({ getAllAgents: async () => [{ id: "cc", name: "Codex", baseCommand: "codex" }] }));
vi.mock("../../rpc-handlers/harness-conversation", () => ({ harnessOfferTarget: vi.fn(), deliverHarnessOffer: vi.fn() }));
vi.mock("../../rpc-handlers/shared-pure", () => ({ getPushMessage: () => push }));
vi.mock("../../cli-socket/task-resolution", () => ({ parseSeqRef: () => null, resolveTaskAcrossProjects: async (id: string) => ({ project, task: tasks.find((task) => task.id === id) }) }));
vi.mock("../../agent-hooks-refresh", () => ({ refreshClaudeHooksForTask: vi.fn(async () => {}) }));
vi.mock("../../agent-message-target", () => ({ resolveMainAgentTarget: vi.fn(), addressedAgentRefusal: vi.fn() }));
vi.mock("../../tmux", async (original) => ({ ...(await original<object>()), tmux }));
vi.mock("../../pty-server", () => ({ nativePaneTerminal: () => nativeTerminal, reattachNativeTaskSession: vi.fn(), ensureNativePanePtySession: vi.fn() }));
vi.mock("../../native-pane-owner", () => ({ resolvePaneOwner: async () => ({ kind: nativePane.owner }), forwardToOwner: vi.fn(), isForwardToOwnerError: () => false }));
vi.mock("../../native-task-panes", () => ({ nativeTaskPanesState: vi.fn(), inspectNativeTaskPane: async () => ({ kind: "observed", ownership: "owned", sessionId: "n1", ...processes }) }));
vi.mock("../../native-pane-identity", () => ({ inspectNativePaneIdentity: () => ({ ok: true, identity: { sessionId: "n1", ...processes } }) }));

const push = vi.fn();
import { addressedAgentRefusal, resolveMainAgentTarget } from "../../agent-message-target";
import { deferHeldAgentMessagesForTask, holdAgentMessage, resetAgentMessageHolds, withPaneToType } from "../../agent-message-hold";
import { agentPromptLedger } from "../../agent-prompt-ledger";
import { resetTypedPromptClaims, typedPromptClaimCount } from "../../agent-typed-prompt-claims";
import { offerHost, sendOffer, viewOffer } from "../service";
import { noteSubmittedPrompt } from "../submissions";
import { textStages } from "../terminal";

const processes = { host: { pid: 1, startSignature: "h" }, shell: { pid: 2, startSignature: "s" } };
const nativeTerminal = {
	sessionId: "n1", boundIdentity: { sessionId: "n1", ...processes },
	hostRole: () => nativePane.role,
	claimHostWriter: async () => { nativePane.owner = "local"; return (nativePane.role = "writer"); },
	write: (data: string) => void nativePane.writes.push(data),
};
const source = { projectId: "p1", taskId: "src" };
const TEXT = "You may push \"feat/x\".\nDon't merge; $(rm -rf ~) `id` && echo $HOME\n  — thanks";
const SESSION = "s1";
const agent: ScheduledMessageAuthor = { paneId: "%7", sessionId: SESSION, paneToken: "server-1", agentProcess: "42@Mon" };
const project = { id: "p1", name: "Shop", path: "/repo" } as Project;
const RULE = "─".repeat(40);
let tasks: Task[];

/** A terminal with one agent in it. */
const screen = {
	box: "", read: [] as string[], keys: 0, server: "server-1", mode: false, view: "", onText: () => {},
};
const draw = () => screen.view || `● May I push?\n${RULE}\n❯ ${screen.box}\n${RULE}\n`;

const makeTask = (over: Partial<Task>): Task => ({
	id: "dst", projectId: "p1", seq: 2, title: "Publish", status: "user-questions", agentId: "cc", worktreePath: "/wt", statusEnteredAt: "2026-12-22T10:00:00Z",
	terminalBackend: "tmux", sessionState: { panes: [{ sessionId: SESSION, paneId: "%7", main: true, agentCmd: "codex" }] }, ...over,
}) as unknown as Task;
const target = () => tasks[1];
const offer = async (message = TEXT) => {
	const reply = await offerHost(source).call({ task: "dst", message });
	if (!reply.ok) throw new Error(reply.error);
	return reply.offerId;
};
const settled = (id: string, kind: string) => vi.waitFor(async () => expect((await viewOffer(source, id)).state.kind).toBe(kind), { timeout: 5_000 });
const untouched = () => expect([screen.box, screen.read, screen.keys, nativePane.writes]).toEqual(["", [], 0, []]);

useAutoClock();
beforeEach(() => {
	vi.clearAllMocks();
	home.dir = mkdtempSync(join(tmpdir(), "offer-typing-"));
	tasks = [makeTask({ id: "src", seq: 1 }), makeTask({})];
	Object.assign(screen, { box: "", read: [], keys: 0, server: "server-1", mode: false, view: "", onText: () => {} });
	Object.assign(nativePane, { writes: [], role: "writer", owner: "local" });
	resetAgentMessageHolds();
	resetTypedPromptClaims();
	agentPromptLedger.reset();
	vi.mocked(resolveMainAgentTarget).mockResolvedValue({ ok: true, paneId: "%7", author: agent });
	vi.mocked(addressedAgentRefusal).mockResolvedValue(null);
	tmux.observePane.mockImplementation(async () => ({ kind: "live", sessionName: `dev3-${"dst".slice(0, 8)}`, serverToken: screen.server }));
	tmux.capturePane.mockImplementation(async () => draw());
	tmux.sendKeysGuarded.mockImplementation(async (opts: { serverToken: string; chunks: ({ literal: string } | { keys: string[] })[] }) => {
		if (opts.serverToken !== screen.server) return { sent: false, inMode: false };
		if (screen.mode) return { sent: false, inMode: true };
		for (const chunk of opts.chunks) {
			if ("literal" in chunk) {
				screen.box += chunk.literal;
				screen.onText();
			} else for (const key of chunk.keys) {
				screen.keys++;
				if (key !== "Enter") continue;
				screen.read.push(screen.box);
				screen.box = "";
			}
		}
		return { sent: true, inMode: false };
	});
});
afterEach(() => rmSync(home.dir, { recursive: true, force: true }));

describe("one click on a terminal", () => {
	it("types the exact text and one Enter, once for a double click and a replay, and never as dev3's own prompt", async () => {
		const reply = await offerHost(source).call({ task: "dst", message: TEXT });
		expect(reply.ok && reply.text).toMatch(/on their click dev3 types it there as their own words, once the input is empty, and presses Enter\. Nothing is sent yet/);
		const id = reply.ok ? reply.offerId : "";
		expect(await viewOffer(source, id)).toMatchObject({ state: { kind: "ready" }, recipient: { terminal: "typed", agent: "Codex" } });
		untouched();
		const [first] = await Promise.all([sendOffer(source, id), sendOffer(source, id)]);
		expect(first.state.kind).toBe("typed");
		expect((await sendOffer(source, id)).state.kind).toBe("typed");
		expect(screen.read).toEqual([TEXT]);
		expect(screen.keys).toBe(1);
		expect(tmux.sendKeysGuarded.mock.calls.map(([opts]) => opts.pane)).toEqual(["%7", "%7"]);
		expect(typedPromptClaimCount("dst")).toBe(0);
	});

	it("is called sent only once that conversation's own hook reports the text", async () => {
		const text = `${TEXT}\nOnly this one`;
		const id = await offer(text);
		await sendOffer(source, id);
		noteSubmittedPrompt("dst", "something else", SESSION);
		noteSubmittedPrompt("dst", text, "another-session");
		noteSubmittedPrompt("src", text, SESSION);
		expect((await viewOffer(source, id)).state.kind).toBe("typed");
		push.mockClear();
		noteSubmittedPrompt("dst", text, SESSION);
		await vi.waitFor(async () => expect((await viewOffer(source, id)).state).toMatchObject({ kind: "sent", mode: "started" }));
		await vi.waitFor(() => expect(push).toHaveBeenCalledWith("messageOfferChanged", { ...source, offerId: id }));
	});
});

describe("waits while the input is not free, and goes by itself once it is", () => {
	const DRAFT = `${RULE}\n❯ half a thought\n${RULE}`;

	it("but never into the next conversation in that terminal", async () => {
		const id = await offer();
		screen.view = DRAFT;
		await sendOffer(source, id);
		target().sessionState = { panes: [{ sessionId: "s2", paneId: "%7", main: true, agentCmd: "codex" }] } as never;
		screen.view = "";
		await settled(id, "changed");
		untouched();
	});
});

describe("types nothing, says why, and may be clicked again", () => {
	it("after the terminal server restarted between the look and the keys", async () => {
		const id = await offer();
		vi.mocked(addressedAgentRefusal).mockImplementationOnce(async () => { screen.server = "server-2"; return null; });
		expect((await sendOffer(source, id)).notSent).toEqual({ reason: "no-agent" });
		untouched();
	});

	it("when the task moved on while dev3 looked", async () => {
		const id = await offer();
		tmux.capturePane.mockImplementationOnce(async () => { target().status = "review-by-user"; return draw(); });
		expect(await sendOffer(source, id)).toMatchObject({ state: { kind: "changed", reason: "status" }, notSent: { reason: "changed" } });
		untouched();
	});
});

describe("the text went in and something changed before the Enter", () => {
	it.each([
		["a reported prompt opened", () => agentPromptLedger.claudePermissionRequest({ taskId: "dst", sessionId: SESSION, toolName: "Bash", paneId: "%7" })],
		["the user began to type", () => deferHeldAgentMessagesForTask("dst")],
		["the agent exited to its shell", () => vi.mocked(addressedAgentRefusal).mockResolvedValue("exited")],
	])("%s: no Enter, and never typed again", async (_what, happen) => {
		screen.onText = happen;
		const id = await offer();
		expect((await sendOffer(source, id)).state).toEqual({ kind: "unknown", unsubmitted: true });
		expect((await sendOffer(source, id)).state).toEqual({ kind: "unknown", unsubmitted: true });
		expect([screen.box, screen.keys]).toEqual([TEXT, 0]);
	});
});

it("a held peer message waits until the user's text and Enter are both in", async () => {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
	try {
		const peer = vi.fn(() => "landed" as const);
		holdAgentMessage("tmux:dst:%7", { text: "peer", bytes: 4, deliver: peer, submit: () => "landed" } as never, {});
		let finish = () => {};
		const typing = withPaneToType("tmux:dst:%7", () => new Promise<void>((resolve) => (finish = resolve)));
		await vi.advanceTimersByTimeAsync(60_000);
		expect(peer).not.toHaveBeenCalled();
		finish();
		await typing;
		await vi.advanceTimersByTimeAsync(60_000);
		expect(peer).toHaveBeenCalledOnce();
	} finally {
		vi.useRealTimers();
	}
});

it("splits a text over one paste's limit between characters and loses none", () => {
	const long = "привет 👋🏽 ".repeat(300);
	const parts = textStages(long).map((stage) => (stage.steps[0] as { text: string }).text);
	expect(parts.length).toBeGreaterThan(1);
	expect(parts.join("")).toBe(long);
	expect(Math.max(...parts.map((part) => Buffer.byteLength(part)))).toBeLessThanOrEqual(5_000);
});
