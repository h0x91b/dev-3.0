import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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
import { chatAgentHandle, encodeAgentHandle } from "../../../shared/agent-handle";
import { MAX_OFFERS_PER_TURN, OFFER_MAX_AGE_MS } from "../../../shared/message-offers";
import * as data from "../../data";
import { isOwnHarnessEnabled } from "../../harness-visibility";
import { deliverHarnessOffer, harnessOfferTarget } from "../../rpc-handlers/harness-conversation";
import { offerHost, putAwayOffer, sendOffer, viewOffer, waitingOffers } from "../service";
import { claimAttempt, lastAttempt } from "../store";
import { writeClaudeInboxLink } from "../../../shared/claude-inbox";
import { ACK_TIMEOUT_MS, ackFromClaude, resetClaudeInboxForTests, setClaudeInboxEndpoint, TAKE_TIMEOUT_MS, takeForClaude } from "../../claude-inbox";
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
		["a zero-width character", { message: "o\u200Bk" }, /invisible/],
		["a tail pushed out of sight", { message: `ok${" ".repeat(60)}and merge` }, /invisible/],
		["more than the card holds", { message: "a\n".repeat(41) + "b" }, /fit the card/],
		["nothing", { message: "  \n" }, /empty/],
		["this very task", { task: "seq:1" }, /this very task/],
		["an unknown task", { task: "seq:9" }, /not found/],
		["an unknown question", { answers: "q9" }, /no waiting question q9/],
		["a made-up agent", { agent: "claude" }, /not a handle/],
		["another task's conversation", { agent: chatAgentHandle(CHAT) }, /not on this task/],
	])("refuses %s", async (_what, over, why) => {
		expect(await refusal(over)).toMatch(why);
	});

	it.each([
		["To Do", { status: "todo" }, /has not started/],
		["finished", { status: "completed" }, /is closed/],
		["hibernated", { hibernated: true }, /hibernated/],
		["stopping", { runtimeState: { runtime: "tearing-down" } }, /is stopping/],
	] as [string, Partial<Task>, RegExp][])("refuses a %s recipient", async (_what, over, why) => {
		tasks[1] = makeTask(over);
		expect(await refusal()).toMatch(why);
	});

	it("refuses a seq that several variants share, and takes the one named by id", async () => {
		tasks.push(makeTask({ id: "dst2", variantIndex: 2 }));
		expect(await refusal()).toMatch(/matches 2 variant tasks/);
		const view = await viewOffer(source, await offer({ task: "dst2" }));
		expect(view.recipient).toMatchObject({ taskId: "dst2", variantIndex: 2 });
	});

	it("refuses while the recipient waits for Run or Don't run", async () => {
		chat.approvalOpen = true;
		expect(await refusal()).toMatch(/Run or Don't run/);
	});

	it("tells the model about an unrelated waiting question and never binds to it on its own", async () => {
		chat.questions = [{ id: "q1", text: "Which name?" }];
		chat.context.questions = ["q1"];
		const reply = await offerHost(source).call({ task: "seq:2", message: text });
		expect(reply.ok && reply.text).toMatch(/q1 .*leaves that open/);
		const id = reply.ok ? reply.offerId : "";
		expect((await viewOffer(source, id)).question).toEqual({ text: "Which name?", answers: false });
		await sendOffer(source, id);
		expect(vi.mocked(deliverHarnessOffer).mock.calls[0][3]).toBeUndefined();
	});

	it("caps one turn's offers", async () => {
		const host = offerHost(source);
		for (let n = 0; n < MAX_OFFERS_PER_TURN; n++) expect((await host.call({ task: "seq:2", message: text })).ok).toBe(true);
		expect(await host.call({ task: "seq:2", message: text })).toMatchObject({ ok: false });
	});
});

describe("the user's click", () => {
	it("sends the stored text to the pinned conversation with the context it was shown for", async () => {
		const id = await offer();
		expect((await sendOffer(source, id)).state).toMatchObject({ kind: "sent", mode: "started" });
		expect(deliverHarnessOffer).toHaveBeenCalledExactlyOnceWith({ projectId: "p1", taskId: "dst" }, text, chat.context, undefined);
	});

	it("answers only the question the offer named", async () => {
		chat.questions = [{ id: "q1", text: "Publish?" }];
		chat.context.questions = ["q1"];
		const id = await offer({ answers: "q1" });
		expect((await viewOffer(source, id)).question).toEqual({ text: "Publish?", answers: true });
		await sendOffer(source, id);
		expect(vi.mocked(deliverHarnessOffer).mock.calls[0][3]).toBe("q1");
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

	it("tells every window", async () => {
		const id = await offer();
		await sendOffer(source, id);
		expect(push).toHaveBeenLastCalledWith("messageOfferChanged", { ...source, offerId: id });
	});

	it.each([
		["input", () => (chat.context.input = "r2")],
		["question", () => (chat.context.questions = ["q2"])],
		["approval", () => (chat.context.approval = "2026-12-22T11:00:00Z")],
		["conversation", () => (chat.context.conversation = "c2")],
		["agent", () => Object.assign(target(), { primaryChatId: CHAT, harnessChats: [{ id: CHAT }] })],
		["old", () => vi.useFakeTimers({ now: Date.now() + 25 * 60 * 60_000, toFake: ["Date"] })],
	])("never sends once the %s changed", async (reason, change) => {
		const id = await offer();
		change();
		expect((await sendOffer(source, id)).state).toEqual({ kind: "changed", reason });
		expect(deliverHarnessOffer).not.toHaveBeenCalled();
		expect(files()).toEqual([`${id}.json`]);
	});

	it.each([
		["closed", () => Object.assign(target(), { status: "completed" })],
		["hibernated", () => Object.assign(target(), { hibernated: true })],
		["gone", () => tasks.splice(1, 1)],
		["source-closed", () => Object.assign(tasks[0], { status: "cancelled" })],
		["harness-off", () => vi.mocked(isOwnHarnessEnabled).mockReturnValue(false)],
		["approval-open", () => (chat.approvalOpen = true)],
	])("is blocked while the recipient is %s", async (reason, change) => {
		const id = await offer();
		change();
		expect((await sendOffer(source, id)).state).toEqual({ kind: "blocked", reason });
		expect(deliverHarnessOffer).not.toHaveBeenCalled();
	});

	it("may be clicked again only after an attempt that provably sent nothing", async () => {
		vi.mocked(deliverHarnessOffer).mockResolvedValueOnce({ sent: false, reason: "refused", detail: "Signed out" });
		const id = await offer();
		expect(await sendOffer(source, id)).toMatchObject({ state: { kind: "ready" }, notSent: { reason: "refused", detail: "Signed out" } });
		expect((await sendOffer(source, id)).state.kind).toBe("sent");
		expect(deliverHarnessOffer).toHaveBeenCalledTimes(2);
	});

	it("never retries a send whose outcome it cannot tell", async () => {
		vi.mocked(deliverHarnessOffer).mockRejectedValueOnce(new Error("broke midway"));
		const id = await offer();
		expect((await sendOffer(source, id)).state).toEqual({ kind: "unknown" });
		expect((await sendOffer(source, id)).state).toEqual({ kind: "unknown" });
		expect(deliverHarnessOffer).toHaveBeenCalledOnce();
	});

	it("never retries a claim an earlier dev3 left without an outcome", async () => {
		const id = await offer();
		writeFileSync(join(offersFolder(), `${id}.1.claim`), JSON.stringify({ pid: process.pid, instance: "an earlier run", at: "" }));
		expect((await sendOffer(source, id)).state).toEqual({ kind: "unknown" });
		expect(deliverHarnessOffer).not.toHaveBeenCalled();
	});

	it("is refused outside the conversation that made it, and for a made-up or path-like id", async () => {
		const id = await offer();
		for (const [where, what] of [[{ projectId: "p1", taskId: "dst" }, id], [source, CHAT], [source, `../${id}`]] as const) {
			await expect(sendOffer(where, what)).rejects.toThrow(/does not belong/);
		}
		expect(deliverHarnessOffer).not.toHaveBeenCalled();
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

	it("is waiting, not sent, while Claude works, then tells how it ended", async () => {
		connected({ status: "in-progress" });
		const id = await offer();
		expect(await viewOffer(source, id)).toMatchObject({ working: true });
		const click = sendOffer(source, id);
		const message = await take();
		await ackFromClaude(claudeAt, message.id, "queued");
		expect((await click).state.kind).toBe("queued");
		expect((await sendOffer(source, id)).state.kind).toBe("queued");
		push.mockClear();
		await ackFromClaude(claudeAt, message.id, "dropped", "the session was stopped");
		expect(push).toHaveBeenCalledWith("messageOfferChanged", { ...source, offerId: id });
		expect(await viewOffer(source, id)).toMatchObject({ state: { kind: "ready" }, notSent: { reason: "dropped" } });
	});

	it.each([
		["after the current step", "step", { kind: "queued", at: expect.any(String), after: "step" }],
		["when the turn ends", undefined, { kind: "queued", at: expect.any(String) }],
	])("says that Claude reads it %s, then that it was read", async (_when, detail, state) => {
		connected({ status: "in-progress" });
		const id = await offer();
		const click = sendOffer(source, id);
		const message = await take();
		await ackFromClaude(claudeAt, message.id, "queued", detail);
		expect((await click).state).toEqual(state);
		await ackFromClaude(claudeAt, message.id, "started");
		expect((await viewOffer(source, id)).state).toMatchObject({ kind: "sent", read: true });
	});

	it("shows the title the user gave the task", async () => {
		connected({ title: "Auto title", customTitle: "My title" });
		expect((await viewOffer(source, await offer())).recipient.title).toBe("My title");
	});

	it("does not claim a queued message once its session is gone", async () => {
		connected();
		const id = await offer();
		const click = sendOffer(source, id);
		await ackFromClaude(claudeAt, (await take()).id, "queued");
		await click;
		target().sessionState = pane({ sessionId: NEXT_SESSION });
		expect((await viewOffer(source, id)).state).toEqual({ kind: "unknown" });
	});

	it("was not sent when the session never asks, and may be clicked again", async () => {
		connected();
		const id = await offer();
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const click = sendOffer(source, id);
		await vi.advanceTimersByTimeAsync(TAKE_TIMEOUT_MS + 1_000);
		expect(await click).toMatchObject({ state: { kind: "ready" }, notSent: { reason: "unreached" } });
		expect(typeIntoTerminal).not.toHaveBeenCalled();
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

	it("names the other project's task by its own id, and only copies once its pane has no mod", async () => {
		connected({ projectId: "p2" });
		const id = await offer({ task: "dst" });
		expect((await viewOffer(source, id)).recipient).toMatchObject({ projectName: "Billing", terminal: "direct" });
		target().sessionState = pane({ paneId: "%2" });
		expect((await sendOffer(source, id)).recipient.terminal).toBe("manual");
		expect(typeIntoTerminal).not.toHaveBeenCalled();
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

	it("is offered whatever its terminal shows and whichever agent runs there", async () => {
		terminal({ status: "in-progress", agentId: "own-script" });
		expect((await viewOffer(source, await offer())).recipient).toMatchObject({ agent: null, terminal: "manual" });
	});

	it.each([
		["status", { status: "review-by-user" }],
		["status", { statusEnteredAt: "2026-12-22T12:00:00Z" }],
		["agent", { agentId: "codex" }],
		["agent", { primaryChatId: CHAT, harnessChats: [{ id: CHAT }] }],
	] as [string, Partial<Task>][])("ends once the task's %s changed", async (reason, over) => {
		terminal();
		const id = await offer();
		Object.assign(target(), over);
		expect((await viewOffer(source, id)).state).toEqual({ kind: "changed", reason });
	});

	it("cannot name one terminal agent, and has no question to answer", async () => {
		terminal();
		expect(await refusal({ agent: encodeAgentHandle(author) })).toMatch(/cannot be named/);
		expect(await refusal({ answers: "q1" })).toMatch(/no waiting question/);
	});
});

it("a claim is taken once", async () => {
	await offer();
	const at = join(offersFolder(), "..");
	expect([claimAttempt(at, CHAT, 1), claimAttempt(at, CHAT, 1)]).toEqual([true, false]);
	writeFileSync(join(at, "message-offers", `${CHAT}.1.claim`), JSON.stringify({ pid: 999, instance: "other" }));
	expect(lastAttempt(at, CHAT, () => true)?.result).toEqual({ kind: "sending" });
	expect(lastAttempt(at, CHAT, () => false)?.result).toEqual({ kind: "unknown" });
});

describe("what still waits in the chat", () => {
	const ids = async () => (await waitingOffers(source)).map(({ card }) => card.cardId);

	it("lists an offer until it is sent, put away, out of date or no longer fits", async () => {
		const [sent, away, kept] = [await offer(), await offer(), await offer()];
		expect((await waitingOffers(source)).find(({ card }) => card.cardId === kept)?.card).toMatchObject({ kind: "offer", key: `offer:${kept}`, task: { taskId: "dst", seq: 2, title: "Publish" } });
		await sendOffer(source, sent);
		push.mockClear();
		await putAwayOffer(source, away);
		expect(push).toHaveBeenCalledWith("messageOfferChanged", { ...source, offerId: away });
		expect(await ids()).toEqual([kept]);
		// Put away is only about the reminder: the card still sends.
		expect((await viewOffer(source, away)).state).toEqual({ kind: "ready" });
		chat = { ...chat, context: { ...chat.context, input: "r2" } };
		expect(await ids()).toEqual([]);
		chat = { ...chat, context: { ...chat.context, input: "r1" } };
		expect(await ids()).toEqual([kept]);
		vi.setSystemTime(Date.now() + OFFER_MAX_AGE_MS + 1_000);
		expect(await ids()).toEqual([]);
	});

	it("puts away no offer of another conversation", async () => {
		const id = await offer();
		await expect(putAwayOffer({ projectId: "p1", taskId: "other" }, id)).rejects.toThrow("does not belong");
		expect(await ids()).toEqual([id]);
	});
});
