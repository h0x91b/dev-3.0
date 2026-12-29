import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const env = vi.hoisted(() => ({ home: "", task: null as unknown }));
vi.mock("../paths", () => ({ get DEV3_HOME() { return `${env.home}/.dev3.0`; } }));
vi.mock("../../shared/user-home", () => ({ resolveUserHome: () => env.home }));
vi.mock("../data", () => ({
	loadProjects: vi.fn(async () => [{ id: "p1" }]),
	loadVirtualProjects: vi.fn(async () => []),
	loadTasks: vi.fn(async () => [env.task]),
	getProject: vi.fn(async () => ({ id: "p1" })),
}));
vi.mock("../agent-message-log", () => ({ appendAgentMessageLogReceipt: vi.fn() }));
vi.mock("../agent-message-target", () => ({ resolveMainAgentTarget: vi.fn(async () => ({ ok: true, paneId: "%1", author: null })) }));
vi.mock("../scheduled-message-author", () => ({ liveAgentPaneIds: vi.fn(async () => ["%1"]), resolveScheduledMessageAuthorPane: vi.fn() }));
vi.mock("../claude-peer-delivery", () => ({ NO_LONGER_WANTED: "the message was no longer wanted" }));
vi.mock("../reply-reminders", () => ({ settleResolvedReminders: vi.fn() }));
vi.mock("../pr-watch-runner", () => ({ holdMergeOffer: vi.fn() }));
vi.mock("../scheduled-message-scheduler", () => ({ deliverReleasedNotices: vi.fn(), releaseDueAfterTurn: vi.fn() }));

import { wrapPrStatusMessage } from "../../shared/agent-message-envelope";
import type { ScheduledMessageAuthor, Task } from "../../shared/types";
import { rememberTurn, resetExtraAgentExitStateForTests } from "../extra-agent-exit-state";
import { resolveScheduledMessageAuthorPane } from "../scheduled-message-author";
import { deliverReleasedNotices } from "../scheduled-message-scheduler";
import { fileTurnEndNotice, releaseTurnEndNotices, resetTurnEndNoticesForTests } from "../turn-end-notices";

const SESSION = "019a0000-0000-7000-8000-000000000001";
const pane = { kind: "pane" as const, paneId: "%1" };
let rollout: string;
const task = () => env.task as Task;
const waiting = () => readdirSync(join(env.home, ".dev3.0/turn-end-notices"));
const event = (payload: object) => appendFileSync(rollout, `${JSON.stringify({ type: "event_msg", payload })}\n`);
const pr = (id: string, text: string, about: string) => fileTurnEndNotice(task(), { id, text, target: pane }, { about, notDuringQuestion: true });
const handedOver = () => vi.mocked(deliverReleasedNotices).mock.calls;

beforeEach(() => {
	env.home = mkdtempSync(join(tmpdir(), "dev3-turn-end-"));
	env.task = { id: "t1", projectId: "p1", status: "in-progress", sessionState: { panes: [{ paneId: "%1", agentCmd: "codex", sessionId: SESSION, main: true }] } };
	const dir = join(env.home, ".codex/sessions/2026/12/29");
	mkdirSync(dir, { recursive: true });
	rollout = join(dir, `rollout-2026-12-29T10-00-00-${SESSION}.jsonl`);
	writeFileSync(rollout, `${JSON.stringify({ type: "session_meta", payload: { id: SESSION, source: "cli" } })}\n`);
	vi.mocked(deliverReleasedNotices).mockReset().mockImplementation(async (_task, message) => ({ delivery: { status: "held" }, sent: message }));
	resetExtraAgentExitStateForTests();
	resetTurnEndNoticesForTests();
});
afterEach(() => rmSync(env.home, { recursive: true, force: true }));

describe("notices that wait for a terminal agent's turn to end", () => {
	it("survive a dev3 restart in a turn, and go once, as one message, when an API error ends it without a Stop", async () => {
		event({ type: "task_started" });
		pr("a", "PR 7 is red", "pr:7");
		pr("b", "PR 8 merged", "pr:8");
		pr("c", "PR 7 merged", "pr:7");
		await releaseTurnEndNotices();
		// The turn map and the hand-overs were only in memory.
		resetTurnEndNoticesForTests();
		await releaseTurnEndNotices();
		expect(handedOver()).toEqual([]);

		event({ type: "task_complete", error: { message: "usage limit" } });
		await releaseTurnEndNotices();
		await releaseTurnEndNotices();
		expect(handedOver()).toHaveLength(1);
		const [, message, , fate] = handedOver()[0]!;
		expect(message.text).toMatch(/PR 8 merged[\s\S]*PR 7 merged/);
		expect(message.text).not.toContain("red");
		expect(waiting()).toHaveLength(2);

		fate!.landed!();
		expect(waiting()).toEqual([]);
		await releaseTurnEndNotices();
		expect(handedOver()).toHaveLength(1);
	});

	it("say once, at the end and as it is now, what is still watched", async () => {
		const status = (prNumber: number, otherWatched: number[]) => wrapPrStatusMessage({ prNumber, url: `https://github.com/a/b/pull/${prNumber}`, notices: [{ kind: "merged" }], remaining: [], otherWatched, completion: "pinned" });
		event({ type: "task_started" });
		pr("a", status(7, [8, 9]), "pr:7");
		pr("b", status(8, [9]), "pr:8");
		// The agent began to watch one more PR in the turn; #8 is not off the task yet.
		env.task = { ...task(), prWatches: [8, 9, 10].map((prNumber) => ({ id: `w${prNumber}`, until: "merged", prNumber })) };
		event({ type: "task_complete" });
		await releaseTurnEndNotices();
		const { text } = handedOver()[0]![1];
		expect(text.match(/Still watching.*/g)).toEqual(["Still watching <pr:9>, <pr:10>. Act per your task rules."]);
		expect(text).toMatch(/<pr:7> merged[\s\S]*<pr:8> merged[\s\S]*Still watching/);
	});

	it("go to the idle agent when their subscriber's old pane and a parked reviewer still look busy", async () => {
		event({ type: "task_started" });
		rememberTurn("t1:%0", "UserPromptSubmit");
		vi.mocked(resolveScheduledMessageAuthorPane).mockResolvedValue({ ok: false, reason: "not-running" } as never);
		env.task = { ...task(), sessionState: { panes: [
			{ paneId: "%1", agentCmd: "claude", sessionId: "main", main: true },
			{ paneId: null, agentCmd: "codex", sessionId: SESSION, main: false, parked: true },
		] } };
		const subscriber = { paneId: "%0" } as ScheduledMessageAuthor;
		fileTurnEndNotice(task(), { id: "a", text: "PR 7 merged", target: pane }, { about: "pr:7", subscriber });
		await releaseTurnEndNotices();
		expect(handedOver()).toHaveLength(1);
		expect(handedOver()[0]![1].target).toEqual(pane);
	});

	it("are taken back when a turn starts, or the agent asks the user, before they are typed", async () => {
		pr("a", "PR 7 merged", "pr:7");
		await releaseTurnEndNotices();
		const [, , check] = handedOver()[0]!;
		expect(await check!.verify!()).toBeNull();
		rememberTurn("t1:%1", "UserPromptSubmit");
		expect(await check!.verify!()).toBe("");
		rememberTurn("t1:%1", "Stop");
		env.task = { ...task(), status: "user-questions" };
		expect(await check!.verify!()).toBe("");
		check!.onRefused!("");
		await releaseTurnEndNotices();
		expect(handedOver()).toHaveLength(1);

		env.task = { ...task(), status: "in-progress" };
		await releaseTurnEndNotices();
		expect(handedOver()).toHaveLength(2);
	});
});
