import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessComposerAccount, HarnessConversationEvent } from "../../../shared/harness-conversation";
import { harnessTaskDataDir } from "../../../shared/project-storage";
import { setOwnHarnessEnabled } from "../../harness-visibility";
import type { HarnessAccountWorker } from "../account-worker";
import { COMPOSER_FILE, HarnessConversations, lastChoicePath, type ConversationDeps } from "../conversation";
import { LOCK_FILE } from "../lock";
import type { HarnessEvent, HarnessTurnRequest, HarnessTurnResult } from "../protocol";

let dev3Home: string;
let pushes: HarnessConversationEvent[];
let requests: HarnessTurnRequest[];
let release: () => void;
const project = { id: "p1", path: "/projects/app" };
const task = { id: "t1", worktreePath: "/wt/t1" };
const taskDir = () => harnessTaskDataDir(dev3Home, project, task.id);

const textDelta = (delta: string): HarnessEvent => ({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta } });

/** Streams two deltas, then waits for `release()` before ending the assistant message and the turn. */
function fakeWorker() {
	const abort = vi.fn();
	const worker = {
		piVersion: "1.7.0",
		abort,
		models: async () => [{ provider: "fake", id: "fake-text", name: "Fake text" }],
		runTurn: async (request: HarnessTurnRequest, onEvent?: (event: HarnessEvent) => void) => {
			requests.push(request);
			onEvent?.({ type: "agent_start" });
			onEvent?.(textDelta("Hel"));
			onEvent?.(textDelta("lo"));
			await new Promise<void>((resolve) => {
				release = resolve;
			});
			onEvent?.({ type: "message_end", message: { role: "assistant" } });
			return { runId: request.runId, outcome: "settled", piVersion: "1.7.0" } as HarnessTurnResult;
		},
	};
	return { worker: worker as unknown as HarnessAccountWorker, abort };
}

function service(over: Partial<ConversationDeps> = {}, accounts: HarnessComposerAccount[] = [{ id: "acc-1", label: "Work", signedIn: true }], activeId: string | null = null) {
	const { worker, abort } = fakeWorker();
	const conversations = new HarnessConversations({
		dev3Home,
		piAccounts: async () => ({ accounts, activeId }),
		defaultModel: (accountId) => ({ provider: "default", id: `model-of-${accountId}` }),
		account: async (accountId) => ({ id: accountId, agentDir: `/accounts/${accountId}` }),
		worker: () => worker,
		push: (event) => pushes.push(event),
		...over,
	});
	return { conversations, abort };
}

const settledPushes = () => vi.waitFor(() => expect(pushes[pushes.length - 1]?.kind).toBe("turn-ended"));

beforeEach(() => {
	dev3Home = mkdtempSync(join(tmpdir(), "harness-conversation-"));
	pushes = [];
	requests = [];
	setOwnHarnessEnabled(true);
});

afterEach(() => setOwnHarnessEnabled(false));

describe("harness conversations", () => {
	it("refuses everything while the setting is off and writes nothing", async () => {
		setOwnHarnessEnabled(false);
		const { conversations } = service();
		const disabled = { name: "HarnessUnavailableError", reason: "disabled" };
		await expect(conversations.conversation(project, task)).rejects.toMatchObject(disabled);
		await expect(conversations.models("acc-1")).rejects.toMatchObject(disabled);
		await expect(conversations.setChoice(project, task.id, { accountId: "acc-1", model: null })).rejects.toMatchObject(disabled);
		await expect(conversations.send(project, task, "hi")).rejects.toMatchObject(disabled);
		expect(existsSync(taskDir())).toBe(false);
		expect(existsSync(lastChoicePath(dev3Home))).toBe(false);
		expect(pushes).toEqual([]);
	});

	it("sends one turn and pushes its start, text, message end and end in order", async () => {
		const { conversations } = service();
		const { runId } = await conversations.send(project, task, "  say hello  ");
		expect(requests[0]).toMatchObject({ runId, prompt: "say hello", cwd: task.worktreePath, model: { provider: "default", id: "model-of-acc-1" } });
		expect((await conversations.conversation(project, task)).runningRunId).toBe(runId);
		release();
		await settledPushes();
		const ids = { projectId: project.id, taskId: task.id, runId };
		expect(pushes).toEqual([
			{ ...ids, kind: "turn-started", prompt: "say hello", at: expect.any(String) },
			{ ...ids, kind: "assistant-delta", delta: "Hel" },
			{ ...ids, kind: "assistant-delta", delta: "lo" },
			{ ...ids, kind: "assistant-done" },
			{ ...ids, kind: "turn-ended", outcome: "settled" },
		]);
		expect((await conversations.conversation(project, task)).runningRunId).toBeNull();
		expect(existsSync(join(taskDir(), LOCK_FILE))).toBe(false);
	});

	it("refuses a second message while a turn runs, and an empty one", async () => {
		const { conversations } = service();
		await conversations.send(project, task, "first");
		await expect(conversations.send(project, task, "second")).rejects.toMatchObject({ name: "HarnessTaskBusyError" });
		await expect(conversations.send(project, { ...task, id: "t2" }, "   ")).rejects.toThrow("empty");
		release();
		await settledPushes();
		expect(requests).toHaveLength(1);
	});

	it("tells the caller when another dev3 holds the task's lock, and pushes nothing", async () => {
		const { conversations } = service();
		mkdirSync(taskDir(), { recursive: true });
		writeFileSync(join(taskDir(), LOCK_FILE), JSON.stringify({ pid: process.ppid, instance: "another-dev3", runId: "theirs", startedAt: "x" }));
		await expect(conversations.send(project, task, "hi")).rejects.toMatchObject({ name: "HarnessTaskBusyError" });
		expect(pushes).toEqual([]);
	});

	it("aborts the running turn through its worker", async () => {
		const { conversations, abort } = service();
		expect(conversations.abort(task.id)).toBe(false);
		const { runId } = await conversations.send(project, task, "go");
		expect(conversations.abort(task.id)).toBe(true);
		expect(abort).toHaveBeenCalledWith(runId);
		release();
		await settledPushes();
	});

	it("keeps the choice a message went out with, for this task and as the last one used", async () => {
		const accounts = [
			{ id: "acc-1", label: "One", signedIn: true },
			{ id: "acc-2", label: "Two", signedIn: null },
		];
		const { conversations } = service({}, accounts);
		const picked = { accountId: "acc-2", model: { provider: "fake", id: "fake-text" } };
		expect((await conversations.setChoice(project, task.id, picked)).choice).toEqual(picked);
		expect(JSON.parse(readFileSync(join(taskDir(), COMPOSER_FILE), "utf8"))).toEqual(picked);
		await conversations.send(project, task, "hi");
		expect(requests[0].model).toEqual(picked.model);
		release();
		await settledPushes();
		// Another task with no choice of its own starts from the last one used.
		expect((await conversations.composer(project, "t2")).choice).toEqual(picked);
		await expect(conversations.setChoice(project, task.id, { accountId: "nope", model: null })).rejects.toThrow("Unknown pi account");
	});

	it("defaults to the registry's account, else the first usable one, and disables the composer without any", async () => {
		const accounts = [
			{ id: "signed-out", label: "Out", signedIn: false },
			{ id: "acc-1", label: "One", signedIn: true },
			{ id: "acc-2", label: "Two", signedIn: true },
		];
		expect((await service({}, accounts, "acc-2").conversations.composer(project, task.id)).choice).toEqual({
			accountId: "acc-2",
			model: { provider: "default", id: "model-of-acc-2" },
		});
		expect((await service({}, accounts, "signed-out").conversations.composer(project, task.id)).choice?.accountId).toBe("acc-1");
		const none = service({}, [{ id: "signed-out", label: "Out", signedIn: false }]).conversations;
		expect((await none.composer(project, task.id)).choice).toBeNull();
		await expect(none.send(project, task, "hi")).rejects.toMatchObject({ name: "HarnessNoAccountError" });
		expect(existsSync(lastChoicePath(dev3Home))).toBe(false);
	});

	it("lists the account's models from its worker", async () => {
		expect(await service().conversations.models("acc-1")).toEqual([{ provider: "fake", id: "fake-text", name: "Fake text" }]);
	});
});
