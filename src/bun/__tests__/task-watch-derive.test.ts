import { describe, expect, it } from "vitest";
import type { Task } from "../../shared/types";
import { deriveWatchItem, isActionable, sortWatchItems, type TaskWatchSnapshot, type WatchObservation } from "../../shared/task-watch";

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
		harnessWork: null,
		primaryChatId: null,
		...overrides,
	};
}

const derive = (o: WatchObservation) => deriveWatchItem(o, STARTED);
const kinds = (o: WatchObservation) => derive(o).conditions.map((c) => c.kind);

describe("deriveWatchItem", () => {
	it("flags an exited agent in a working column, but not a running one", () => {
		const exited = task({ agentExitedAt: ago(40) });
		const item = derive(obs(exited));
		expect(item.agent).toEqual({ state: "exited", since: ago(40) });
		expect(item.conditions[0]).toMatchObject({ kind: "agent-exited", id: "agent-exited", version: ago(40), actionable: true });
		expect(item.conditions[0]!.reason).toContain('"Agent is Working"');
		expect(kinds(obs(task()))).not.toContain("agent-exited");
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

	it("says unknown, never stalled, when nothing was observed", () => {
		const item = derive(obs(task({ runtimeState: undefined }), { lastActivityMs: null }));
		expect(item.agent.state).toBe("unknown");
		expect(item.turn.state).toBe("unknown");
		expect(item.lastActivityAt).toBeNull();
		expect(item.conditions.map((c) => [c.kind, c.actionable])).toEqual([["activity-unknown", false]]);
		expect(isActionable(item)).toBe(false);
	});

	it("reads a terminal task migrated to a primary dev3 chat as harness-run, not as an exited agent", () => {
		const migrated = task({ agentExitedAt: ago(30), runtimeState: { runtime: "idle", updatedAt: NOW }, sessionState: { panes: [] } });
		const busy = derive(obs(migrated, { primaryChatId: "c1", harnessWork: "turn" }));
		expect(busy.agent).toEqual({ state: "harness" });
		expect(busy.turn).toEqual({ state: "busy", since: null, source: "harness" });
		expect(busy.conditions.filter((c) => c.actionable)).toEqual([]);
		expect(busy.conditions.map((c) => c.kind)).not.toContain("agent-disconnected");
		// Without the migration the same record is a lost terminal, and with a live shell an exit.
		expect(derive(obs(migrated)).agent.state).toBe("disconnected");
		const shellOnly = { ...migrated, runtimeState: { runtime: "running" as const, updatedAt: NOW } };
		expect(derive(obs(shellOnly)).conditions[0]!.kind).toBe("agent-exited");
		expect(derive(obs(shellOnly, { primaryChatId: "c1", harnessWork: "turn" })).events).toEqual([]);
	});

	it("reads work beside the turns as busy in the background, with nothing for a coordinator to wake for", () => {
		const waits = derive(obs(task({ status: "in-progress" }), { primaryChatId: "c1", harnessWork: "background" }));
		expect(waits.turn).toMatchObject({ state: "busy", background: true });
		expect(waits.events).toEqual([]);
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
});
