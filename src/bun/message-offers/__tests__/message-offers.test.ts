import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, ScheduledMessageAuthor, Task } from "../../../shared/types";
import type { ChatOfferTarget, OfferDelivery } from "../../harness/conversation";

const home = vi.hoisted(() => ({ dir: "" }));
vi.mock("../../paths", () => ({ get DEV3_HOME() { return home.dir; } }));
vi.mock("../../project-storage-live", () => ({ liveStorage: (project: unknown) => project }));
vi.mock("../../data", () => ({ getProject: vi.fn(), getTask: vi.fn(), loadTasks: vi.fn(), loadProjects: vi.fn(), loadVirtualProjects: vi.fn(async () => []) }));
vi.mock("../../harness-visibility", () => ({ isOwnHarnessEnabled: vi.fn(() => true) }));
vi.mock("../../agents", () => ({ getAllAgents: vi.fn(async () => [{ id: "cc", name: "Claude", baseCommand: "claude" }]) }));
vi.mock("../../rpc-handlers/harness-conversation", () => ({ harnessOfferTarget: vi.fn(), deliverHarnessOffer: vi.fn() }));
vi.mock("../../turn-attention", () => ({ raiseTurnAttention: vi.fn() }));
vi.mock("../../rpc-handlers/shared-pure", () => ({ getPushMessage: () => push }));
const typing = vi.hoisted(() => ({ possible: true }));
vi.mock("../terminal", () => ({ canTypeIntoTerminals: () => typing.possible, mainTerminalAgent: vi.fn(async () => author), typeIntoTerminal: vi.fn() }));
vi.mock("../../cli-socket/task-resolution", async () => {
	const { parseTaskHandle } = await import("../../../shared/task-refs");
	return {
		parseSeqRef: parseTaskHandle,
		withQualifiedTaskRef: async (params: { taskId: string }) => {
			const ref = parseTaskHandle(params.taskId);
			return ref?.project ? { taskId: `seq:${ref.seq}`, projectId: ref.project } : params;
		},
		resolveTaskFromParams: async ({ taskId, projectId }: { taskId: string; projectId: string }) => {
			const found = tasks.filter((task) => task.projectId === projectId && `seq:${task.seq}` === taskId);
			if (found.length > 1) throw new Error(`Task ref "${taskId}" matches ${found.length} variant tasks`);
			if (!found[0]) throw new Error("Task not found");
			return { project: projects.find((project) => project.id === projectId), task: found[0] };
		},
		resolveTaskAcrossProjects: async (id: string) => {
			const task = tasks.find((entry) => entry.id === id);
			return task ? { project: projects.find((project) => project.id === task.projectId), task } : null;
		},
	};
});

const push = vi.fn();
import { chatAgentHandle } from "../../../shared/agent-handle";
import * as data from "../../data";
import { isOwnHarnessEnabled } from "../../harness-visibility";
import { deliverHarnessOffer, harnessOfferTarget } from "../../rpc-handlers/harness-conversation";
import { restartGate } from "../../restart-gate";
import { raiseTurnAttention } from "../../turn-attention";
import { cancelOffer, offerHost, putAwayOffer, releaseHeldOffers, sendOffer, viewOffer, waitingOffers } from "../service";
import { writeClaudeInboxLink } from "../../../shared/claude-inbox";
import { ACK_TIMEOUT_MS, ackFromClaude, resetClaudeInboxForTests, setClaudeInboxEndpoint, takeForClaude } from "../../claude-inbox";
import { agentPromptLedger } from "../../agent-prompt-ledger";
import { typeIntoTerminal } from "../terminal";

const CHAT = "11111111-1111-4111-8111-111111111111";
const source = { projectId: "p1", taskId: "src" };
const text = "You may commit, push and open the PR. Do not merge.";
const author: ScheduledMessageAuthor = { paneId: "%3", sessionId: "s1", paneToken: "tok", agentProcess: "42@Mon" };
let projects: Project[];
let tasks: Task[];
let chat: ChatOfferTarget;

const makeTask = (over: Partial<Task>): Task => ({ id: "dst", projectId: "p1", seq: 2, title: "Publish", status: "in-progress", agentId: "builtin-dev3", worktreePath: "/wt", statusEnteredAt: "2026-12-22T10:00:00Z", ...over }) as Task;
const target = () => tasks.find((task) => task.id === "dst")!;
const files = () => readdirSync(offersFolder());
function offersFolder(root = home.dir): string {
	for (const entry of readdirSync(root, { withFileTypes: true, recursive: true })) if (entry.isDirectory() && entry.name === "message-offers") return join(entry.parentPath, entry.name);
	throw new Error("no offers folder");
}

async function offer(over: Record<string, string> = {}): Promise<string> {
	const reply = await offerHost(source).call({ task: "seq:2", message: text, ...over });
	if (!reply.ok) throw new Error(reply.error);
	return reply.offerId;
}
const refusal = async (over: Record<string, string> = {}) => {
	const reply = await offerHost(source).call({ task: "seq:2", message: text, ...over });
	return reply.ok ? null : reply.error;
};
const terminal = (over: Partial<Task> = {}) => {
	tasks[1] = makeTask({ agentId: "cc", status: "user-questions", ...over });
};

beforeEach(() => {
	vi.clearAllMocks();
	typing.possible = true;
	vi.mocked(typeIntoTerminal).mockReset().mockResolvedValue({ kind: "typed" });
	home.dir = mkdtempSync(join(tmpdir(), "message-offers-"));
	projects = [{ id: "p1", name: "Shop", path: "/repo" }, { id: "p2", name: "Billing", path: "/billing" }] as Project[];
	tasks = [makeTask({ id: "src", seq: 1, title: "Coordinator" }), makeTask({})];
	chat = { context: { conversation: "c1", input: "r1", questions: [], approval: null }, questions: [], working: false, approvalOpen: false };
	vi.mocked(isOwnHarnessEnabled).mockReturnValue(true);
	vi.mocked(harnessOfferTarget).mockImplementation(async () => structuredClone(chat));
	vi.mocked(deliverHarnessOffer).mockResolvedValue({ sent: true, mode: "started" });
	vi.mocked(data.getProject).mockImplementation(async (id) => {
		const project = projects.find((entry) => entry.id === id);
		if (!project) throw new Error("no project");
		return project;
	});
	vi.mocked(data.getTask).mockImplementation(async (project, id) => {
		const task = tasks.find((entry) => entry.id === id && entry.projectId === project.id);
		if (!task) throw new Error("no task");
		return task;
	});
});
afterEach(() => {
	vi.useRealTimers();
	rmSync(home.dir, { recursive: true, force: true });
});

describe("making an offer", () => {
	it("stores it, shows it and sends nothing", async () => {
		const id = await offer();
		const view = await viewOffer(source, id);
		expect(view).toMatchObject({ text, state: { kind: "ready" }, recipient: { projectName: "Shop", seq: 2, title: "Publish", agent: null } });
		await viewOffer(source, id);
		expect(deliverHarnessOffer).not.toHaveBeenCalled();
		expect(files()).toEqual([`${id}.json`]);
	});

	it.each([
		["a slash command", { message: "/clear" }, /command/],
		["a shell escape", { message: "!rm -rf ." }, /command/],
		["a hidden direction mark", { message: "ok \u202Egpj" }, /invisible/],
		["a tail pushed out of sight", { message: `ok${" ".repeat(60)}and merge` }, /invisible/],
		["this very task", { task: "seq:1" }, /this very task/],
		["another task's conversation", { agent: chatAgentHandle(CHAT) }, /not on this task/],
	])("refuses %s", async (_what, over, why) => {
		expect(await refusal(over)).toMatch(why);
	});
});

describe("the user's click", () => {
	it("sends the stored text to the pinned conversation with the context it was shown for", async () => {
		const id = await offer();
		expect((await sendOffer(source, id)).state).toMatchObject({ kind: "sent", mode: "started" });
		expect(deliverHarnessOffer).toHaveBeenCalledExactlyOnceWith({ projectId: "p1", taskId: "dst" }, text, chat.context, undefined, undefined);
	});

	it("goes once for a double click, a second window and a replay", async () => {
		let finish: (outcome: OfferDelivery) => void = () => {};
		vi.mocked(deliverHarnessOffer).mockImplementation(() => new Promise((resolve) => (finish = resolve)));
		const id = await offer();
		const first = sendOffer(source, id);
		await vi.waitFor(() => expect(deliverHarnessOffer).toHaveBeenCalled());
		expect((await sendOffer(source, id)).state.kind).toBe("sending");
		finish({ sent: true, mode: "steered" });
		expect((await first).state).toMatchObject({ kind: "sent", mode: "steered" });
		expect((await sendOffer(source, id)).state.kind).toBe("sent");
		expect(deliverHarnessOffer).toHaveBeenCalledOnce();
	});

	it.each([
		["input", () => (chat.context.input = "r2")],
		["conversation", () => (chat.context.conversation = "c2")],
		["agent", () => Object.assign(target(), { primaryChatId: CHAT, harnessChats: [{ id: CHAT }] })],
	])("never sends once the %s changed", async (reason, change) => {
		const id = await offer();
		change();
		expect((await sendOffer(source, id)).state).toEqual({ kind: "changed", reason });
		expect(deliverHarnessOffer).not.toHaveBeenCalled();
		expect(files()).toEqual([`${id}.json`]);
	});

	it("never retries a send whose outcome it cannot tell", async () => {
		vi.mocked(deliverHarnessOffer).mockRejectedValueOnce(new Error("broke midway"));
		const id = await offer();
		expect((await sendOffer(source, id)).state).toEqual({ kind: "unknown" });
		expect((await sendOffer(source, id)).state).toEqual({ kind: "unknown" });
		expect(deliverHarnessOffer).toHaveBeenCalledOnce();
	});

	it("is refused outside the conversation that made it, and for a made-up or path-like id", async () => {
		const id = await offer();
		for (const [where, what] of [[{ projectId: "p1", taskId: "dst" }, id], [source, CHAT], [source, `../${id}`]] as const) {
			await expect(sendOffer(where, what)).rejects.toThrow(/does not belong/);
		}
		expect(deliverHarnessOffer).not.toHaveBeenCalled();
	});
});

describe("a click while dev3 waits to restart", () => {
	const DEAD_PID = 999_999_999;
	beforeEach(() => {
		restartGate.hold("another chat's work");
		restartGate.requestRestart({ source: "update", perform: async () => ({ restarting: true }) });
		vi.mocked(deliverHarnessOffer).mockImplementation(async () => (restartGate.refusesTurns() ? { sent: false, reason: "restart" } : { sent: true, mode: "started" }));
		vi.mocked(data.loadProjects).mockImplementation(async () => projects);
		vi.mocked(data.loadTasks).mockImplementation(async (project) => tasks.filter((task) => task.projectId === project.id));
	});
	afterEach(() => restartGate.resetForTests());
	const sends = () => vi.mocked(deliverHarnessOffer).mock.calls.length;
	const click = async () => {
		const id = await offer();
		expect((await sendOffer(source, id)).state).toEqual({ kind: "held" });
		vi.mocked(deliverHarnessOffer).mockClear();
		return id;
	};
	/** The dev3 that took the click is gone; the next one starts with its files. */
	const nextDev3 = () => {
		for (const name of files().filter((each) => /claim|result/.test(each))) {
			const path = join(offersFolder(), name);
			const record = JSON.parse(readFileSync(path, "utf8"));
			if (record.pid) writeFileSync(path, JSON.stringify({ ...record, pid: DEAD_PID, instance: "gone" }));
		}
		restartGate.resetForTests();
	};

	it("goes once after the restart, also when that dev3 crashed between its claim and the send", async () => {
		const id = await click();
		expect(await waitingOffers(source)).toEqual([]);
		// It claimed the send and died: the claim has no result.
		writeFileSync(join(offersFolder(), `${id}.2.claim`), JSON.stringify({ pid: DEAD_PID, instance: "crashed", then: "held" }));
		nextDev3();
		await Promise.all([releaseHeldOffers(), releaseHeldOffers()]);
		await releaseHeldOffers();
		expect((await viewOffer(source, id)).state).toMatchObject({ kind: "sent" });
		// Under the offer's own id, which the chat takes once if the crash came after the send (`deliverOffer`).
		expect(vi.mocked(deliverHarnessOffer).mock.calls.map((call) => call[4])).toEqual([id]);
	});

	it("goes at once when the restart is cancelled, and never when the user cancelled the click", async () => {
		const [goes, stays] = [await click(), await click()];
		expect(await cancelOffer(source, stays)).toMatchObject({ state: { kind: "ready" }, notSent: { reason: "cancelled" } });
		restartGate.cancel();
		await vi.waitFor(async () => expect((await viewOffer(source, goes)).state.kind).toBe("sent"));
		nextDev3();
		await releaseHeldOffers();
		expect(sends()).toBe(1);
		expect(vi.mocked(deliverHarnessOffer).mock.calls[0][4]).toBe(goes);
	});

	it("does not go once the task moved on: it then waits on the user until he puts it away", async () => {
		const id = await click();
		chat.context.input = "r2";
		vi.mocked(deliverHarnessOffer).mockResolvedValue({ sent: false, reason: "changed" });
		nextDev3();
		await releaseHeldOffers();
		expect((await viewOffer(source, id)).state).toEqual({ kind: "changed", reason: "input" });
		expect((await waitingOffers(source)).map(({ card }) => card.cardId)).toEqual([id]);
		expect(raiseTurnAttention).toHaveBeenCalledOnce();
		await putAwayOffer(source, id);
		expect(await waitingOffers(source)).toEqual([]);
	});

	it("is left to another dev3 that still runs and keeps it", async () => {
		const id = await click();
		const path = join(offersFolder(), `${id}.1.result.json`);
		writeFileSync(path, JSON.stringify({ kind: "held", pid: process.ppid, instance: "other" }));
		restartGate.resetForTests();
		await releaseHeldOffers();
		expect(sends()).toBe(0);
		expect((await viewOffer(source, id)).state.kind).toBe("held");
	});
});

const SESSION = "aaaaaaaa-1111-4111-8111-111111111111";
const NEXT_SESSION = "bbbbbbbb-1111-4111-8111-111111111111";
const pane = (over: object = {}) => ({ panes: [{ sessionId: SESSION, paneId: "%1", main: true, ...over }] }) as unknown as Task["sessionState"];
const claudeAt = { taskId: "dst", sessionId: SESSION, paneId: "%1" };

describe("a live Claude Code terminal where dev3 cannot type (Windows)", () => {
	beforeEach(() => void (typing.possible = false));
	const connected = (over: Partial<Task> = {}) => {
		terminal({ sessionState: pane(), ...over });
		setClaudeInboxEndpoint(join(home.dir, "sockets", "1.sock"));
		writeClaudeInboxLink(SESSION, { protocol: 1, taskId: "dst", paneId: "%1" }, home.dir);
	};
	/** The session's mod: it takes what waits and says what became of it. */
	const take = () => vi.waitFor(async () => {
		const message = await takeForClaude(claudeAt);
		expect(message).not.toBeNull();
		return message!;
	});
	afterEach(() => {
		resetClaudeInboxForTests();
		vi.restoreAllMocks();
	});

	it("gets the exact text as the user's, once for a double click, and is called sent only when its turn began", async () => {
		connected();
		const reply = await offerHost(source).call({ task: "seq:2", message: text });
		expect(reply.ok && reply.text).toMatch(/button that sends this text.*Nothing is sent yet/);
		const id = reply.ok ? reply.offerId : "";
		expect(await viewOffer(source, id)).toMatchObject({ state: { kind: "ready" }, recipient: { agent: "Claude", terminal: "direct" } });
		expect(await takeForClaude(claudeAt)).toBeNull();
		const clicks = [sendOffer(source, id), sendOffer(source, id)];
		const message = await take();
		expect(message).toMatchObject({ origin: "user", text, sessionId: SESSION });
		expect((await viewOffer(source, id)).state.kind).toBe("sending");
		await ackFromClaude(claudeAt, message.id, "started");
		await Promise.all(clicks);
		expect((await sendOffer(source, id)).state).toMatchObject({ kind: "sent", mode: "started" });
		expect(await takeForClaude(claudeAt)).toBeNull();
		expect(deliverHarnessOffer).not.toHaveBeenCalled();
	});

	it("is unknown when the session has the text and falls silent, and never goes twice", async () => {
		connected();
		let silence = () => {};
		const real = globalThis.setTimeout;
		vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number) => {
			if (ms !== ACK_TIMEOUT_MS) return real(fn, ms);
			silence = fn;
			return undefined;
		}) as never);
		const id = await offer();
		const click = sendOffer(source, id);
		await take();
		expect((await sendOffer(source, id)).state.kind).toBe("sending");
		expect(await takeForClaude(claudeAt)).toBeNull();
		silence();
		expect((await click).state).toEqual({ kind: "unknown" });
		expect((await sendOffer(source, id)).state).toEqual({ kind: "unknown" });
		expect(await takeForClaude(claudeAt)).toBeNull();
		expect(typeIntoTerminal).not.toHaveBeenCalled();
	});

	it("gets nothing when the task moves on between the click and the hand-over", async () => {
		connected();
		const id = await offer();
		const click = sendOffer(source, id);
		await vi.waitFor(() => expect(files()).toContain(`${id}.1.claim`));
		target().status = "review-by-user";
		await vi.waitFor(async () => {
			await takeForClaude(claudeAt);
			expect(files()).toContain(`${id}.1.result.json`);
		});
		expect(await click).toMatchObject({ state: { kind: "changed", reason: "status" }, notSent: { reason: "changed" } });
		expect(typeIntoTerminal).not.toHaveBeenCalled();
	});

	it("is refused while a prompt is open there: a message must not look like its answer", async () => {
		connected();
		const id = await offer();
		vi.spyOn(agentPromptLedger, "isPromptOpen").mockImplementation((taskId, paneId) => taskId === "dst" && paneId === "%1");
		expect((await sendOffer(source, id)).state).toEqual({ kind: "blocked", reason: "approval-open" });
		expect(await refusal()).toMatch(/a message cannot answer it/);
		expect(files().filter((name) => name.endsWith(".claim"))).toEqual([]);
	});

	it("never passes a conversation's message to the next one in the same pane", async () => {
		connected();
		const id = await offer();
		target().sessionState = pane({ sessionId: NEXT_SESSION });
		writeClaudeInboxLink(NEXT_SESSION, { protocol: 1, taskId: "dst", paneId: "%1" }, home.dir);
		expect((await sendOffer(source, id)).state).toEqual({ kind: "changed", reason: "conversation" });
	});
});

describe("a terminal dev3 can reach in no way (Windows)", () => {
	beforeEach(() => void (typing.possible = false));

	it("gets a card to copy from, and never a send, whoever asks for one", async () => {
		terminal();
		const reply = await offerHost(source).call({ task: "seq:2", message: text });
		expect(reply.ok && reply.text).toMatch(/only copies it: they open that task, paste and send it themselves/);
		const id = reply.ok ? reply.offerId : "";
		push.mockClear();
		await Promise.all([sendOffer(source, id), sendOffer(source, id)]);
		expect(await sendOffer(source, id)).toMatchObject({ text, state: { kind: "ready" }, recipient: { agent: "Claude", terminal: "manual" } });
		expect(files()).toEqual([`${id}.json`]);
		expect(deliverHarnessOffer).not.toHaveBeenCalled();
		expect(push).not.toHaveBeenCalled();
		expect(typeIntoTerminal).not.toHaveBeenCalled();
	});
});

it("puts away no offer of another conversation", async () => {
	await expect(putAwayOffer({ projectId: "p1", taskId: "other" }, await offer())).rejects.toThrow("does not belong");
});
