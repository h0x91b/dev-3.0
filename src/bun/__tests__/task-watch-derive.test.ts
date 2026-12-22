import { describe, expect, it } from "vitest";
import type { Task } from "../../shared/types";
import {
	deriveWatchItem,
	formatWatchSnapshot,
	isActionable,
	sortWatchItems,
	type TaskWatchSnapshot,
	type WatchObservation,
} from "../../shared/task-watch";

const NOW = Date.parse("2026-12-21T12:00:00.000Z");
const STARTED = Date.parse("2026-12-21T08:00:00.000Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

function task(overrides: Partial<Task> = {}): Task {
	return {
		id: "child-1",
		seq: 11,
		projectId: "proj-a",
		title: "Child task",
		description: "",
		status: "in-progress",
		baseBranch: "main",
		worktreePath: "/wt/child-1",
		branchName: "feat/x",
		groupId: null,
		variantIndex: null,
		agentId: "claude",
		configId: null,
		createdAt: ago(600),
		updatedAt: ago(5),
		statusEnteredAt: ago(30),
		runtimeState: { runtime: "running", updatedAt: NOW - 3_600_000 },
		sessionState: { panes: [{ paneId: "%1", agentCmd: "claude", sessionId: "s-live", agentId: "claude", configId: null, main: true }] },
		...overrides,
	} as Task;
}

function obs(t: Task, overrides: Partial<WatchObservation> = {}): WatchObservation {
	return {
		task: t,
		projectName: "Proj A",
		ref: `seq:${t.seq}`,
		relation: "child",
		variantIndex: null,
		customColumns: [],
		lastActivityMs: NOW - 60_000,
		approvals: [],
		prompts: [],
		lastReport: null,
		lastParentMessageAt: null,
		prMerged: false,
		prNumber: null,
		mainTurn: null,
		harnessRunning: null,
		primaryChatId: null,
		...overrides,
	};
}

const derive = (o: WatchObservation) => deriveWatchItem(o, STARTED);
const kinds = (o: WatchObservation) => derive(o).conditions.map((c) => c.kind);

describe("deriveWatchItem", () => {
	it("keeps a healthy quiet job off the actionable list, with its column and runtime apart", () => {
		const item = derive(obs(task(), { lastActivityMs: NOW - 3 * 3_600_000, mainTurn: { event: "UserPromptSubmit", at: NOW - 3 * 3_600_000 } }));
		expect(item.conditions).toEqual([]);
		expect(item.events).toEqual([]);
		expect(item.column).toEqual({ status: "in-progress", customColumnId: null, label: "Agent is Working" });
		expect(item.agent).toEqual({ state: "running" });
		expect(item.turn).toEqual({ state: "busy", since: ago(180), source: "hooks" });
	});

	it("flags an exited agent in a working column, but not a running one", () => {
		const exited = task({ agentExitedAt: ago(40) });
		const item = derive(obs(exited));
		expect(item.agent).toEqual({ state: "exited", since: ago(40) });
		expect(item.conditions[0]).toMatchObject({ kind: "agent-exited", id: "agent-exited", version: ago(40), actionable: true });
		expect(item.conditions[0]!.reason).toContain('"Agent is Working"');
		expect(kinds(obs(task()))).not.toContain("agent-exited");
	});

	it("reports a lost terminal as information only, never as an event", () => {
		const item = derive(obs(task({ runtimeState: { runtime: "idle", updatedAt: NOW } })));
		expect(item.agent.state).toBe("disconnected");
		expect(item.conditions.map((c) => [c.kind, c.actionable])).toEqual([["agent-disconnected", false]]);
		expect(item.events).toEqual([]);
	});

	it("ignores a prompt left by a replaced agent and raises a live one", () => {
		const t = task({ status: "user-questions", statusEnteredAt: ago(12) });
		const stale = derive(obs(t, { prompts: [{ paneId: "%9", sessionId: "s-old", toolName: "Bash", openedAt: NOW - 20 * 60_000 }] }));
		expect(stale.conditions.map((c) => c.kind)).toEqual(["needs-input", "stale-prompt"]);
		expect(stale.conditions.find((c) => c.kind === "stale-prompt")!.actionable).toBe(false);

		const sameSessionReplaced = derive(obs(t, { prompts: [{ paneId: "%1", sessionId: "s-old", toolName: "Bash", openedAt: NOW - 60_000 }] }));
		expect(sameSessionReplaced.conditions.map((c) => c.kind)).toContain("stale-prompt");

		const live = derive(obs(t, { prompts: [{ paneId: "%1", sessionId: "s-live", toolName: "Bash", openedAt: NOW - 5 * 60_000 }] }));
		expect(live.conditions.map((c) => c.kind)).toEqual(["prompt-open"]);
		expect(live.waiting).toEqual([{ on: "user", kind: "prompt", detail: "prompt open (Bash)", since: ago(5) }]);
	});

	it("says who a question waits on: the parent when the child reported last", () => {
		const t = task({ status: "user-questions", statusEnteredAt: ago(12) });
		const onParent = derive(obs(t, { lastReport: { at: ago(14), subject: "contract ready", messageId: "m1" }, lastParentMessageAt: ago(60) }));
		expect(onParent.conditions[0]).toMatchObject({ kind: "needs-input", version: ago(12), since: ago(12) });
		expect(onParent.conditions[0]!.reason).toContain('"contract ready"');
		expect(onParent.waiting[0]).toMatchObject({ on: "parent", kind: "reply" });
		expect(onParent.lastUpdate).toEqual({ kind: "report", at: ago(14) });

		const onUser = derive(obs(t, { lastReport: { at: ago(90), subject: null, messageId: null }, lastParentMessageAt: ago(60) }));
		expect(onUser.waiting[0]).toMatchObject({ on: "user", kind: "question" });
	});

	it("puts a pending approval first, and a launch the child asked for on the child", () => {
		const item = derive(obs(task({ status: "review-by-user" }), {
			approvals: [
				{ kind: "complete", requestId: "r-1", createdAt: ago(3), role: "target" },
				{ kind: "launch", requestId: "r-2", createdAt: ago(2), role: "requester", targetTitle: "Helper" },
			],
		}));
		expect(item.conditions.map((c) => c.id)).toEqual(["approval:complete", "approval:launch-other", "review-ready"]);
		expect(item.events[0]).toEqual({ id: "approval:complete", version: "r-1" });
	});

	it("reports a merged PR on an open task, and says so for manual completion", () => {
		const merged = task({ status: "review-by-user", prNumber: 2801, mergeCompletionPrompt: { fingerprint: "f", promptedAt: ago(8), precise: true } });
		const item = derive(obs(merged, { prMerged: true, prNumber: 2801 }));
		expect(item.conditions.map((c) => c.kind)).toEqual(["pr-merged-open"]);
		expect(item.conditions[0]).toMatchObject({ id: "pr-merged-open:2801", version: "1", since: ago(8) });
		expect(item.pr?.state).toBe("merged");
		expect(item.manualCompletion).toBe(false);

		const manual = derive(obs({ ...merged, manualCompletion: true }, { prMerged: true, prNumber: 2801 }));
		expect(manual.manualCompletion).toBe(true);
		expect(manual.conditions[0]!.reason).toContain("manual completion is on");

		const coordinator = derive(obs({ ...merged, taskType: "coordinator" }, { prMerged: true, prNumber: 2801 }));
		expect(coordinator.manualCompletion).toBe(true);
		expect(coordinator.taskType).toBe("coordinator");
		expect(item.taskType).toBeNull();
	});

	it("versions CI by the PR head, so identical refreshes keep it and a new head bumps it", () => {
		const cache = (cachedAt: string, lastCommitAt: string) => ({
			number: 7, url: "u", ciStatus: "failure" as const, reviewState: "changes_requested" as const, unresolvedCount: 0,
			mergeState: { mergeable: "MERGEABLE", status: "BLOCKED", state: "OPEN" }, checks: [], prTitle: "t", isDraft: false, cachedAt, lastCommitAt,
		});
		const at = (cachedAt: string, head: string) => derive(obs(task({ prNumber: 7, prStatusCache: cache(cachedAt, head) }), { prNumber: 7 })).events;
		const first = at(ago(30), ago(100));
		expect(first).toEqual([{ id: "ci-failed:7", version: ago(100) }, { id: "changes-requested:7", version: ago(100) }]);
		expect(at(ago(15), ago(100))).toEqual(first);
		expect(at(ago(1), ago(2))).toEqual([{ id: "ci-failed:7", version: ago(2) }, { id: "changes-requested:7", version: ago(2) }]);
	});

	it("says unknown, never stalled, when nothing was observed", () => {
		const item = derive(obs(task({ runtimeState: undefined }), { lastActivityMs: null }));
		expect(item.agent.state).toBe("unknown");
		expect(item.turn.state).toBe("unknown");
		expect(item.lastActivityAt).toBeNull();
		expect(item.conditions.map((c) => [c.kind, c.actionable])).toEqual([["activity-unknown", false]]);
		expect(isActionable(item)).toBe(false);
	});

	it("reads a dev3 Agent task's turn from its run lock, never from its card", () => {
		const crashed = derive(obs(task({ agentId: "builtin-dev3", status: "in-progress" }), { harnessRunning: false }));
		expect(crashed.agent.state).toBe("harness");
		expect(crashed.turn).toEqual({ state: "idle", since: null, source: "harness" });
		const secondChatBusy = derive(obs(task({ agentId: "builtin-dev3", status: "review-by-user" }), { harnessRunning: true }));
		expect(secondChatBusy.turn).toEqual({ state: "busy", since: null, source: "harness" });
		const unread = derive(obs(task({ agentId: "builtin-dev3", status: "in-progress" }), { harnessRunning: null }));
		expect(unread.turn).toEqual({ state: "unknown", since: null, source: null });
	});

	it("reads a terminal task migrated to a primary dev3 chat as harness-run, not as an exited agent", () => {
		const migrated = task({ agentExitedAt: ago(30), runtimeState: { runtime: "idle", updatedAt: NOW }, sessionState: { panes: [] } });
		const busy = derive(obs(migrated, { primaryChatId: "c1", harnessRunning: true }));
		expect(busy.agent).toEqual({ state: "harness" });
		expect(busy.turn).toEqual({ state: "busy", since: null, source: "harness" });
		expect(busy.conditions.filter((c) => c.actionable)).toEqual([]);
		expect(busy.conditions.map((c) => c.kind)).not.toContain("agent-disconnected");
		// Without the migration the same record is a lost terminal, and with a live shell an exit.
		expect(derive(obs(migrated)).agent.state).toBe("disconnected");
		const shellOnly = { ...migrated, runtimeState: { runtime: "running" as const, updatedAt: NOW } };
		expect(derive(obs(shellOnly)).conditions[0]!.kind).toBe("agent-exited");
		expect(derive(obs(shellOnly, { primaryChatId: "c1", harnessRunning: true })).events).toEqual([]);
	});

	it("never takes a working column as proof of a turn without a hook report", () => {
		expect(derive(obs(task({ status: "in-progress" }))).turn).toEqual({ state: "unknown", since: null, source: null });
		expect(derive(obs(task({ status: "in-progress" }), { mainTurn: { event: "Stop", at: NOW - 60_000 } })).turn.state).toBe("idle");
	});

	it("raises a launch failure and leaves closed tasks without conditions", () => {
		expect(kinds(obs(task({ launchFailure: { exitCode: 1, at: ago(3), output: null, neverStarted: true, sessionId: "s" } })))).toEqual(["launch-failed"]);
		const done = derive(obs(task({ status: "completed", agentExitedAt: ago(1) }), { prMerged: true, prNumber: 3 }));
		expect(done.closed).toBe(true);
		expect(done.conditions).toEqual([]);
		expect(done.agent.state).toBe("closed");
	});

	it("keeps titles and reasons to one plain line", () => {
		const item = derive(obs(task({ title: "Evil\n\u001b[31mtitle\u0007", status: "user-questions" }), {
			lastReport: { at: ago(1), subject: "line1\nline2", messageId: null },
		}));
		expect(item.title).toBe("Evil [31mtitle");
		expect(item.conditions[0]!.reason).not.toMatch(/[\n\u0000-\u001f]/);
	});
});

describe("sortWatchItems and formatWatchSnapshot", () => {
	function snapshotOf(count: number): TaskWatchSnapshot {
		const items = Array.from({ length: count }, (_, i) => {
			const status = i % 50 === 7 ? "user-questions" : "in-progress";
			return derive(obs(task({ id: `c-${i}`, seq: 100 + i, title: `Child number ${i} with a long descriptive title`, status, statusEnteredAt: ago(i) })));
		});
		const sorted = sortWatchItems(items);
		return {
			v: 1,
			observedAt: new Date(NOW).toISOString(),
			parent: { taskId: "p", projectId: "proj-a", projectName: "Proj A", seq: 1, variantIndex: null, title: "Parent" },
			items: sorted,
			counts: { shown: sorted.length, actionable: sorted.filter(isActionable).length, closedHidden: 12 },
			limits: [],
		};
	}

	it("sorts actionable items first, oldest condition first", () => {
		const { items } = snapshotOf(200);
		expect(items.slice(0, 4).every(isActionable)).toBe(true);
		expect(items.slice(0, 4).map((i) => i.seq)).toEqual([257, 207, 157, 107]);
		expect(isActionable(items[4]!)).toBe(false);
	});

	it("stays compact at scale: every actionable line, a bounded tail, one fold line", () => {
		const text = formatWatchSnapshot(snapshotOf(200), { limit: 20 });
		const lines = text.split("\n");
		expect(lines[0]).toBe("Watching 200 tasks of <seq:1> · 4 need attention · 12 closed hidden (--all)");
		expect(lines.filter((l) => l.startsWith("!"))).toHaveLength(4);
		expect(lines).toHaveLength(1 + 20 + 1);
		expect(lines[lines.length - 1]).toBe("  … 180 more without anything to act on (--limit 0 or --json for all)");
		expect(Math.max(...lines.map((l) => l.length))).toBeLessThanOrEqual(240);
		expect(formatWatchSnapshot(snapshotOf(200), { limit: 0 }).split("\n")).toHaveLength(201);
	});

	it("prints the concrete reason and the report age on an actionable line", () => {
		const item = derive(obs(task({ seq: 3104, title: "Event wake", status: "user-questions", statusEnteredAt: ago(12) }), {
			lastReport: { at: ago(14), subject: "contract ready", messageId: "m" }, lastParentMessageAt: ago(60),
		}));
		const line = formatWatchSnapshot({ ...snapshotOf(0), items: [item], counts: { shown: 1, actionable: 1, closedHidden: 0 } }, { limit: 20 }).split("\n")[1]!;
		expect(line).toMatch(/^! <seq:3104>\s+Event wake\s+Has Questions · agent running\s+waiting for input; reported "contract ready" with no reply from the parent since \(12m\) · report 14m ago$/);
	});
});
