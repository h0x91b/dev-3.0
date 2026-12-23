import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const home = vi.hoisted(() => ({ dir: "" }));
vi.mock("../paths", () => ({ get DEV3_HOME() { return home.dir; } }));
vi.mock("../logger", () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));

import { claudeInboxBellPath, claudeInboxDir, claudeInboxEndpoint, dropClaudeInboxLinkOf, readClaudeInboxReceipt, ringClaudeInboxBell, writeClaudeInboxLink } from "../../shared/claude-inbox";
import type { Task } from "../../shared/types";
import { ACK_TIMEOUT_MS, ackFromClaude, claudeInboxTarget, deliverToClaude, recordClaudeInboxAcks, resetClaudeInboxForTests, setClaudeInboxEndpoint, TAKE_TIMEOUT_MS, takeForClaude } from "../claude-inbox";
import { claudeInboxHandlers } from "../cli-socket/claude-inbox-commands";

const SESSION = "aaaaaaaa-1111-4111-8111-111111111111";
const OTHER = "bbbbbbbb-1111-4111-8111-111111111111";
const target = { taskId: "t1", sessionId: SESSION, paneId: "%1" };
const task = (over: object = {}, pane: object = {}) => ({ id: "t1", sessionState: { panes: [{ sessionId: SESSION, paneId: "%1", main: true, ...pane }] }, ...over }) as unknown as Task;
const recorder = vi.fn(async () => {});
const yes = async () => true;
const send = (over: Partial<Parameters<typeof deliverToClaude>[0]> = {}) => deliverToClaude({ target, origin: "user", text: "push it", owner: { kind: "test" }, stillWanted: yes, ...over });
const everything = () => readdirSync(claudeInboxDir(home.dir)).map((name) => readFileSync(join(claudeInboxDir(home.dir), name), "utf8")).join("\n");

beforeEach(() => {
	home.dir = mkdtempSync(join(tmpdir(), "claude-inbox-"));
	vi.useFakeTimers();
	recorder.mockClear();
	setClaudeInboxEndpoint(`${home.dir}/sockets/1.sock`);
	recordClaudeInboxAcks("test", recorder);
	writeClaudeInboxLink(SESSION, { protocol: 1, taskId: "t1", paneId: "%1" }, home.dir);
});
afterEach(() => {
	resetClaudeInboxForTests();
	vi.useRealTimers();
	rmSync(home.dir, { recursive: true, force: true });
});

describe("which session can take a message", () => {
	it("is the main one whose link names this very task and pane", () => {
		expect(claudeInboxTarget(task())).toEqual(target);
	});

	it.each([
		["another session", task({}, { sessionId: OTHER })],
		["a session with no id yet", task({}, { sessionId: null })],
		["a pane the session has left", task({}, { paneId: "%2" })],
		["another task", task({ id: "t2" })],
		["a parked conversation", task({}, { parked: true })],
		["a path in place of an id", task({}, { sessionId: "../../projects" })],
	])("is not %s", (_what, other) => {
		expect(claudeInboxTarget(other)).toBeNull();
	});

	it.each([`claude --session-id ${SESSION} 'go'`, `claude --resume ${SESSION}`, `claude --resume "${SESSION}" --model x`])("is none once the session is started again (%s) until its new process reports itself", (command) => {
		dropClaudeInboxLinkOf(`claude --resume ${OTHER}`, home.dir);
		dropClaudeInboxLinkOf("claude --continue", home.dir);
		expect(claudeInboxTarget(task())).toEqual(target);
		dropClaudeInboxLinkOf(command, home.dir);
		expect(claudeInboxTarget(task())).toBeNull();
	});

	it("is none while this dev3 listens nowhere, or for a mod that cannot do this", () => {
		writeClaudeInboxLink(SESSION, { protocol: 0, taskId: "t1", paneId: "%1" }, home.dir);
		expect(claudeInboxTarget(task())).toBeNull();
		writeClaudeInboxLink(SESSION, { protocol: 1, taskId: "t1", paneId: "%1" }, home.dir);
		setClaudeInboxEndpoint(null);
		expect(claudeInboxTarget(task())).toBeNull();
	});
});

describe("a delivery", () => {
	it("hands the exact text over once and leaves none of it on disk", async () => {
		const sent = send();
		const [first, second] = await Promise.all([takeForClaude(target), takeForClaude(target)]);
		const message = first ?? second;
		expect([first, second].filter(Boolean)).toHaveLength(1);
		expect(message).toEqual({ id: expect.any(String), origin: "user", sessionId: SESSION, text: "push it" });
		expect(await takeForClaude(target)).toBeNull();
		expect(everything()).not.toContain("push it");
		expect(readClaudeInboxReceipt(message!.id, home.dir)?.taken).toBe(true);
		expect(await ackFromClaude(target, message!.id, "started")).toBe(true);
		await expect(sent).resolves.toBe("acked");
		expect(recorder).toHaveBeenCalledExactlyOnceWith({ kind: "test" }, "started", undefined);
		expect(await ackFromClaude(target, message!.id, "dropped")).toBe(false);
	});

	it("gives nothing to another session, task or pane, and never went when nobody asked", async () => {
		const sent = send();
		for (const wrong of [{ sessionId: OTHER }, { taskId: "t2" }, { paneId: "%9" }, { paneId: null }]) expect(await takeForClaude({ ...target, ...wrong })).toBeNull();
		await vi.advanceTimersByTimeAsync(TAKE_TIMEOUT_MS);
		await expect(sent).resolves.toBe("missed");
		expect(await takeForClaude(target)).toBeNull();
		expect(readdirSync(claudeInboxDir(home.dir)).filter((name) => name.endsWith(".receipt"))).toEqual([]);
	});

	it("looks at the recipient again as the text is taken", async () => {
		const no = send({ stillWanted: async () => false });
		const next = send({ text: "second" });
		expect((await takeForClaude(target))?.text).toBe("second");
		await expect(no).resolves.toBe("withdrawn");
		void next;
	});

	it("does not hand over what timed out during that look", async () => {
		let answer: (ok: boolean) => void = () => {};
		const sent = send({ stillWanted: () => new Promise((resolve) => (answer = resolve)) });
		const take = takeForClaude(target);
		await vi.advanceTimersByTimeAsync(TAKE_TIMEOUT_MS);
		answer(true);
		expect(await take).toBeNull();
		await expect(sent).resolves.toBe("missed");
	});

	it("is unknown, never not-sent, once the session has the text and falls silent; a late report still counts", async () => {
		const sent = send();
		const message = await takeForClaude(target);
		await vi.advanceTimersByTimeAsync(ACK_TIMEOUT_MS);
		await expect(sent).resolves.toBe("silent");
		expect(await ackFromClaude(target, message!.id, "started")).toBe(true);
		expect(recorder).toHaveBeenCalledOnce();
	});

	it("keeps the receipt while Claude queues it, also for a dev3 that did not send it", async () => {
		const sent = send();
		const message = await takeForClaude(target);
		await ackFromClaude(target, message!.id, "queued");
		await expect(sent).resolves.toBe("acked");
		resetClaudeInboxForTests();
		expect(await ackFromClaude({ taskId: "t1", sessionId: OTHER }, message!.id, "started")).toBe(false);
		expect(await ackFromClaude(target, message!.id, "dropped", "the prompt was removed")).toBe(true);
		expect(recorder).toHaveBeenLastCalledWith({ kind: "test" }, "dropped", "the prompt was removed");
	});

	it("lets only another agent's message join the running turn, and keeps its origin", async () => {
		void send({ origin: "peer", atNextStep: true });
		void send({ atNextStep: true });
		expect(await takeForClaude(target)).toMatchObject({ origin: "peer", atNextStep: true });
		expect(await takeForClaude(target)).not.toHaveProperty("atNextStep");
	});

	it("takes the caller's id, once", async () => {
		void send({ id: OTHER });
		await expect(send({ id: OTHER })).rejects.toThrow(/UUID/);
		await expect(send({ id: "../x" })).rejects.toThrow(/UUID/);
		expect((await takeForClaude(target))?.id).toBe(OTHER);
	});
});

describe("the socket", () => {
	it("has no method that puts a message in", () => {
		expect(Object.keys(claudeInboxHandlers).sort()).toEqual(["claude.inboxAck", "claude.inboxTake"]);
	});

	it("records only outcomes it knows", async () => {
		const sent = send();
		const { message } = (await claudeInboxHandlers["claude.inboxTake"]!({ ...target }, {} as never)) as { message: { id: string } };
		const ack = (state: string) => claudeInboxHandlers["claude.inboxAck"]!({ ...target, id: message.id, state }, {} as never);
		expect(await ack("sent")).toEqual({ recorded: false });
		expect(await ack("started")).toEqual({ recorded: true });
		await expect(sent).resolves.toBe("acked");
	});
});

it("dials only dev3's own sockets", () => {
	const ring = (endpoint: string) => ringClaudeInboxBell(SESSION, endpoint, "1", home.dir);
	ring(`${home.dir}/sockets/7.sock`);
	expect(claudeInboxEndpoint(SESSION, home.dir)).toBe(`${home.dir}/sockets/7.sock`);
	for (const bad of ["/tmp/evil.sock", `${home.dir}/sockets/../../evil.sock`]) {
		ring(bad);
		expect(claudeInboxEndpoint(SESSION, home.dir)).toBeNull();
	}
	expect(readFileSync(claudeInboxBellPath(SESSION, home.dir), "utf8")).toContain("evil");
});
