import { describe, expect, it } from "vitest";
import type { TaskStatus } from "../../../shared/types";
import type { LifecycleEvent, LifecycleState } from "../events";
import { transition } from "../machine";

function state(
	status: TaskStatus,
	overrides: Partial<LifecycleState> = {},
): LifecycleState {
	return {
		column: { status, customColumnId: null },
		runtime: { phase: status === "todo" || status === "completed" || status === "cancelled" ? "idle" : "running" },
		facts: {
			hasWorktree: status !== "todo" && status !== "completed" && status !== "cancelled",
			usesWorktrees: true,
			hasPrIdentity: false,
			peerReviewEnabled: true,
		},
		...overrides,
	};
}

describe("task lifecycle transition table", () => {
	it("keeps a late bell from overriding a Stop-hook review move", () => {
		const reviewed = transition(state("in-progress"), {
			type: "moveRequested",
			target: { status: "review-by-ai", customColumnId: null },
		});
		const lateBell = transition(reviewed.next, {
			type: "moveRequested",
			target: { status: "user-questions", customColumnId: null },
			guards: { ifStatus: "in-progress" },
		});

		expect(reviewed.next.column.status).toBe("review-by-ai");
		expect(lateBell.next.column.status).toBe("review-by-ai");
		expect(lateBell.effects).toEqual([]);

		// Reverse order: the Stop-hook still wins when the bell move was processed first.
		const bell = transition(state("in-progress"), {
			type: "moveRequested",
			target: { status: "user-questions", customColumnId: null },
			guards: { ifStatus: "in-progress" },
		});
		const reviewedAfterBell = transition(bell.next, {
			type: "moveRequested",
			target: { status: "review-by-ai", customColumnId: null },
			guards: { ifStatus: "in-progress,user-questions" },
		});
		expect(reviewedAfterBell.next.column.status).toBe("review-by-ai");
	});

	it("reopens a completed task into a custom column, and reserves background launches, through preparation", () => {
		const result = transition(state("completed"), {
			type: "moveRequested",
			target: { customColumnId: "custom-review" },
			runId: "run-reopen",
		});

		expect(result.next.column).toEqual({ status: "in-progress", customColumnId: "custom-review" });
		expect(result.next.runtime).toEqual({
			phase: "preparing",
			stage: "resolving-config",
			runId: "run-reopen",
			origin: { status: "completed", customColumnId: null },
		});
		expect(result.effects.map((effect) => effect.type)).toEqual([
			"refuseMovedAgent",
			"persistRuntime",
			"clearMergeThrottle",
			"prepareTask",
		]);
		expect(result.effects[1]).toMatchObject({
			column: { status: "in-progress", customColumnId: "custom-review" },
		});

		{
			// Reserves background launches through the same moveRequested transition.
			const result = transition(state("todo"), {
				type: "moveRequested",
				runId: "variant-run",
				target: { status: "in-progress", customColumnId: null },
				taskPatch: { groupId: "group-1", variantIndex: 1, agentId: "agent-1" },
				preparation: {
					launch: { label: "variant", agentId: "agent-1", configId: null },
					awaitCompletion: false,
					publishColumn: true,
				},
			});

			expect(result.effects.map((candidate) => candidate.type)).toEqual([
				"persistRuntime",
				"clearMergeThrottle",
				"push",
				"notifyStatusChange",
				"prepareTask",
			]);
			expect(result.effects[0]).toMatchObject({
				column: { status: "in-progress", customColumnId: null },
				taskPatch: { groupId: "group-1", variantIndex: 1, agentId: "agent-1" },
			});
			expect(result.effects[4]).toMatchObject({
				awaitCompletion: false,
				columnReserved: true,
			});
		}
	});

	it("reverts a failed preparation to todo and declares the failure push", () => {
		const preparing = state("in-progress", {
			runtime: {
				phase: "preparing",
				stage: "launching-pty",
				runId: "run-failed",
				origin: { status: "todo", customColumnId: null },
			},
			facts: {
				hasWorktree: true,
				usesWorktrees: true,
				hasPrIdentity: false,
				peerReviewEnabled: true,
			},
		});
		const result = transition(preparing, {
			type: "preparationFailed",
			runId: "run-failed",
			error: "PTY launch failed",
		});

		expect(result.next.column).toEqual({ status: "todo", customColumnId: null });
		expect(result.next.runtime).toEqual({ phase: "idle" });
		expect(result.effects.map((effect) => effect.type)).toEqual([
			"cancelPreparationProcesses",
			"clearTaskRuntime",
			"releasePorts",
			"gracefulAgentExit",
			"destroyTaskPty",
			"killDevServer",
			"judgeFailureWorkspace",
			"runCleanupScript",
			"reapWorktreeProcesses",
			"removeWorktree",
			"persistPreparationFailure",
			"push",
			"push",
		]);
		expect(result.effects[result.effects.length - 1]).toMatchObject({
			type: "push",
			message: "taskPreparationFailed",
		});
	});

	it("leaves a terminal the refusal found running, and the folder, when the retry stops for a live session", () => {
		const preparing = state("in-progress", {
			runtime: { phase: "preparing", stage: "creating-worktree", runId: "run-live", origin: { status: "todo", customColumnId: null } },
			facts: { hasWorktree: false, usesWorktrees: true, hasPrIdentity: false, peerReviewEnabled: true },
		});
		const result = transition(preparing, {
			type: "preparationFailed",
			runId: "run-live",
			error: "This task still has its terminal session running",
			preserveWorkspace: true,
			preserveTerminal: true,
		});

		expect(result.next.column).toEqual({ status: "todo", customColumnId: null });
		expect(result.effects.map((effect) => effect.type)).toEqual([
			"cancelPreparationProcesses",
			"clearTaskRuntime",
			"releasePorts",
			"persistPreparationFailure",
			"push",
			"push",
		]);
	});

	it("asks the agent to quit right before the terminal is killed on every teardown path", () => {
		const cases = [
			["completion", { type: "moveRequested", target: { status: "completed" }, runId: "run-x" }],
			["cancellation", { type: "moveRequested", target: { status: "cancelled" }, runId: "run-x" }],
			["hibernation", { type: "hibernateRequested" }],
			["deletion", { type: "deleteRequested" }],
		] as const;
		for (const [label, event] of cases) {
			const result = transition(state("in-progress"), event as LifecycleEvent);
			const types = result.effects.map((candidate) => candidate.type);
			const exit = types.indexOf("gracefulAgentExit");

			expect(exit, label).toBeGreaterThanOrEqual(0);
			expect(types[exit + 1], label).toBe("destroyTaskPty");
			// Never an abort: a hook that hangs, or an agent that ignores the request, must
			// not keep the worktree alive — the kill that follows is the guarantee.
			expect(result.effects[exit], label).toMatchObject({ onError: "continue" });
		}
	});

	it("ignores cancellation from an obsolete run, cancels the current preparation and ignores its late success", () => {
		const preparing = state("in-progress", {
			runtime: {
				phase: "preparing",
				stage: "creating-worktree",
				runId: "current-run",
				origin: { status: "todo", customColumnId: null },
			},
		});
		const obsolete = transition(preparing, {
			type: "preparationCancelled",
			runId: "obsolete-run",
		});
		expect(obsolete.next).toEqual(preparing);
		expect(obsolete.effects).toEqual([]);

		const cancelled = transition(preparing, {
			type: "preparationCancelled",
			runId: "current-run",
		});

		expect(cancelled.next.column.status).toBe("todo");
		expect(cancelled.effects[0]).toMatchObject({ type: "cancelPreparationProcesses" });
		const lateSuccess = transition(cancelled.next, {
			type: "preparationSucceeded",
			runId: "current-run",
			worktreePath: "/tmp/obsolete",
			branchName: "obsolete",
			origin: { status: "todo", customColumnId: null },
			target: { status: "in-progress", customColumnId: null },
			mode: "activation",
		});
		expect(lateSuccess.effects).toEqual([]);
	});

	it("keeps a manual column move when background preparation finishes", () => {
		const preparing = state("in-progress", {
			runtime: {
				phase: "preparing",
				stage: "creating-worktree",
				runId: "current-run",
				origin: { status: "todo", customColumnId: null },
			},
		});
		const manuallyMoved = transition(preparing, {
			type: "moveRequested",
			target: { status: "review-by-ai", customColumnId: null },
		});

		expect(manuallyMoved.next.column.status).toBe("review-by-ai");
		expect(manuallyMoved.effects.some((effect) => effect.type === "launchColumnAgent")).toBe(false);

		const prepared = transition(manuallyMoved.next, {
			type: "preparationSucceeded",
			runId: "current-run",
			worktreePath: "/tmp/current",
			branchName: "current",
			origin: { status: "todo", customColumnId: null },
			target: { status: "in-progress", customColumnId: null },
			mode: "activation",
			columnReserved: true,
		});

		expect(prepared.next.column.status).toBe("review-by-ai");
		expect(prepared.effects[0]).toMatchObject({
			type: "persistColumn",
			column: { status: "review-by-ai", customColumnId: null },
			patch: "activation",
		});
		expect(prepared.effects[prepared.effects.length - 1]).toMatchObject({
			type: "launchColumnAgent",
			column: { status: "review-by-ai", customColumnId: null },
		});
	});

	it("silences the merge prompt only for a reopened task with a branch, never on a first start", () => {
		const dismisses = (
			origin: "completed" | "todo",
			target: "review-by-user" | "in-progress",
			branchName: string | null,
			usesWorktrees = true,
		) => {
			const preparing = state(target, {
				runtime: {
					phase: "preparing",
					stage: "creating-worktree",
					runId: "run",
					origin: { status: origin, customColumnId: null },
				},
				facts: { hasWorktree: true, usesWorktrees, hasPrIdentity: false, peerReviewEnabled: true },
			});
			return transition(preparing, {
				type: "preparationSucceeded",
				runId: "run",
				worktreePath: "/tmp/wt",
				branchName,
				origin: { status: origin, customColumnId: null },
				target: { status: target, customColumnId: null },
				mode: "activation",
			}).effects.some((effect) => effect.type === "dismissMergePromptForCurrentHead");
		};

		expect(dismisses("completed", "review-by-user", "fix/thing"), "reopen").toBe(true);
		expect(dismisses("todo", "in-progress", "feat/thing"), "first start").toBe(false);
		expect(dismisses("completed", "review-by-user", null, false), "virtual project, no branch").toBe(false);
	});

	it("a prepared task whose save fails keeps its running agent: only that run, still preparing, gets the save retried", () => {
		const preparing = state("in-progress", {
			runtime: { phase: "preparing", stage: "launching-pty", runId: "run", origin: { status: "todo", customColumnId: null } },
		});
		const prepared = transition(preparing, {
			type: "preparationSucceeded",
			runId: "run",
			worktreePath: "/tmp/wt",
			branchName: "b",
			origin: { status: "todo", customColumnId: null },
			target: { status: "in-progress", customColumnId: null },
			mode: "activation",
		});
		const persist = prepared.effects[0]!;
		expect(persist).toMatchObject({ type: "persistColumn", retry: true, expectedRunId: "run", onError: "abort" });
		expect(persist.compensatingEvent).toMatchObject({ type: "preparedPersistFailed", runId: "run" });

		// The actor runs the compensation against the stored card, which still says this run is preparing.
		const stored = transition(preparing, persist.compensatingEvent!);
		expect(stored.next).toEqual(preparing);
		expect(stored.effects).toEqual([expect.objectContaining({ type: "retryPreparedSave", runId: "run" })]);
		// A card already running, preparing a newer run, or back in To Do: nothing, least of all a teardown.
		const newerRun = state("in-progress", { runtime: { phase: "preparing", stage: "launching-pty", runId: "newer", origin: { status: "todo", customColumnId: null } } });
		expect(transition(prepared.next, persist.compensatingEvent!).effects).toEqual([]);
		expect(transition(newerRun, persist.compensatingEvent!).effects).toEqual([]);
		expect(transition(state("todo"), persist.compensatingEvent!).effects).toEqual([]);
	});

	describe("Operations tasks moved to completed or cancelled", () => {
		it("removes a worktree-mode task's workspace (also from To Do, via a derived path) and keeps a plain task's folder", () => {
			for (const target of ["completed", "cancelled"] as const) {
			const opsState = (opsWorktree: boolean) => state("in-progress", {
				facts: { hasWorktree: true, usesWorktrees: false, hasPrIdentity: false, peerReviewEnabled: true, ...(opsWorktree ? { opsWorktree } : {}) },
			});
			const teardown = (current: LifecycleState) => transition(current, {
				type: "moveRequested",
				target: { status: target, customColumnId: null },
				runId: "run",
			}).effects.map((effect) => effect.type);

				const types = teardown(opsState(true));
				expect(types).toContain("removeTaskWorkspace");
				expect(types.indexOf("reapWorktreeProcesses")).toBeLessThan(types.indexOf("removeTaskWorkspace"));
				expect(types.indexOf("removeTaskWorkspace")).toBeLessThan(types.indexOf("persistTerminalTask"));
				expect(types).not.toContain("removeWorktree");

				// From To Do the record has no path (reset or failed preparation).
				const todo = state("todo", {
					facts: { hasWorktree: false, usesWorktrees: false, hasPrIdentity: false, peerReviewEnabled: true, opsWorktree: true },
				});
				const fromTodo = transition(todo, { type: "moveRequested", target: { status: target, customColumnId: null }, runId: "run" });
				expect(fromTodo.effects.find((e) => e.type === "removeTaskWorkspace")).toMatchObject({ allowDerivedPath: true });
				const todoTypes = fromTodo.effects.map((e) => e.type);
				expect(todoTypes.indexOf("removeTaskWorkspace")).toBeLessThan(todoTypes.indexOf("persistTerminalTask"));

				const plain = teardown(opsState(false));
				expect(plain).not.toContain("removeTaskWorkspace");
				expect(plain).not.toContain("removeWorktree");
			}
		});
	});

	describe("plain Operations task with a repo in its own folder moved to completed or cancelled", () => {
		it("removes the attached worktree best-effort with the approved repo, after the reap, and only with the fact", () => {
			for (const target of ["completed", "cancelled"] as const) {
			const make = (attachedRepoInFolder: boolean) => state("in-progress", {
				facts: { hasWorktree: true, usesWorktrees: false, hasPrIdentity: false, peerReviewEnabled: true, ...(attachedRepoInFolder ? { attachedRepoInFolder } : {}) },
			});
			const teardown = (current: LifecycleState, approvedAttachedRepo?: string | null) => transition(current, {
				type: "moveRequested",
				target: { status: target, customColumnId: null },
				runId: "run",
				...(approvedAttachedRepo !== undefined ? { approvedAttachedRepo } : {}),
			}).effects;

				expect(teardown(make(true), "/ops/s/ab/work/wt").find((e) => e.type === "removeAttachedWorktree")).toMatchObject({ approvedAttachedRepo: "/ops/s/ab/work/wt" });
				const effects = teardown(make(true));
				const types = effects.map((e) => e.type);
				expect(effects.find((e) => e.type === "removeAttachedWorktree")).toMatchObject({ onError: "continue", approvedAttachedRepo: null });
				expect(types.indexOf("reapWorktreeProcesses")).toBeLessThan(types.indexOf("removeAttachedWorktree"));
				expect(types.indexOf("removeAttachedWorktree")).toBeLessThan(types.indexOf("persistTerminalTask"));
				expect(types).not.toContain("removeTaskWorkspace");
				expect(teardown(make(false)).map((e) => e.type)).not.toContain("removeAttachedWorktree");
			}
		});
	});

	it("reset removes the attached worktree of a plain Operations task only with the fact and consent, and the workspace of a worktree-mode one (also on delete from To Do)", () => {
		const consent = { worktreePath: "/w", lifecycleStartedAt: "S", attachedRepo: "/w/wt", approvedAttachedRepo: "/w/wt" };
		const make = (attachedRepoInFolder: boolean) => state("in-progress", {
			facts: { hasWorktree: true, usesWorktrees: false, hasPrIdentity: false, peerReviewEnabled: true, worktreePath: "/w", lifecycleStartedAt: "S", attachedRepo: "/w/wt", ...(attachedRepoInFolder ? { attachedRepoInFolder } : {}) },
		});
		const effects = transition(make(true), { type: "resetRequested", consent }).effects;
		const types = effects.map((e) => e.type);

		expect(effects.find((e) => e.type === "removeAttachedWorktree")).toMatchObject({ onError: "continue", approvedAttachedRepo: "/w/wt" });
		// A dialog whose unsaved-work check failed approves nothing, yet the reset still goes ahead.
		const unchecked = transition(make(true), { type: "resetRequested", consent: { ...consent, approvedAttachedRepo: null } }).effects;
		expect(unchecked.find((e) => e.type === "removeAttachedWorktree")).toMatchObject({ approvedAttachedRepo: null });
		expect(unchecked.map((e) => e.type)).not.toContain("reject");
		// Another client swapped the attached repo after the dialog: the consent no longer matches.
		const swapped = transition(make(true), { type: "resetRequested", consent: { ...consent, attachedRepo: "/w/other" } }).effects;
		expect(swapped.map((e) => e.type)).toEqual(["reject"]);
		expect(types.indexOf("reapWorktreeProcesses")).toBeLessThan(types.indexOf("removeAttachedWorktree"));
		expect(types.indexOf("removeAttachedWorktree")).toBeLessThan(types.indexOf("persistResetTask"));
		expect(transition(make(false), { type: "resetRequested", consent }).effects.map((e) => e.type)).not.toContain("removeAttachedWorktree");

		{
			// Reset removes the workspace of a worktree-mode Operations task and not of a plain one.
			const consent = { worktreePath: "/w", lifecycleStartedAt: "S", attachedRepo: null, approvedAttachedRepo: null };
			const make = (opsWorktree: boolean) => state("in-progress", {
				facts: { hasWorktree: true, usesWorktrees: false, hasPrIdentity: false, peerReviewEnabled: true, worktreePath: "/w", lifecycleStartedAt: "S", ...(opsWorktree ? { opsWorktree } : {}) },
			});
			const types = (opsWorktree: boolean) => transition(make(opsWorktree), { type: "resetRequested", consent }).effects.map((e) => e.type);

			const owned = types(true);
			expect(owned).toContain("removeTaskWorkspace");
			expect(owned.indexOf("removeTaskWorkspace")).toBeLessThan(owned.indexOf("persistResetTask"));
			expect(owned).not.toContain("resetWorktree");
			expect(types(false)).not.toContain("removeTaskWorkspace");
		}

		{
			// Deleting a worktree-mode Operations task from To Do still removes its derived workspace.
			const todo = state("todo", {
				facts: { hasWorktree: false, usesWorktrees: false, hasPrIdentity: false, peerReviewEnabled: true, opsWorktree: true },
			});
			const { effects } = transition(todo, { type: "deleteRequested" });

			expect(effects.find((e) => e.type === "removeTaskWorkspace")).toMatchObject({ allowDerivedPath: true });
			const plain = transition(state("todo", { facts: { hasWorktree: false, usesWorktrees: false, hasPrIdentity: false, peerReviewEnabled: true } }), { type: "deleteRequested" });
			expect(plain.effects.some((e) => e.type === "removeTaskWorkspace")).toBe(false);
			// Nothing slow to wait for, so no "Shutting down" flash before the card disappears.
			expect(plain.effects).not.toContainEqual(expect.objectContaining({ view: "shuttingDown" }));
		}
	});

	it("declares teardown effects in the load-bearing order", () => {
		const result = transition(state("in-progress"), {
			type: "moveRequested",
			target: { status: "completed", customColumnId: null },
			runId: "teardown-run",
		});

		expect(result.next.runtime).toEqual({
			phase: "tearing-down",
			targetStatus: "completed",
			runId: "teardown-run",
		});
		expect(result.effects.map((effect) => effect.type)).toEqual([
			// The write that can still call the move off leads, so a refusal costs the live task nothing.
			"persistRuntime",
			// The chime comes before the slow teardown, which aborts the chain when it fails.
			"emitTaskSound",
			"clearTaskRuntime",
			"releasePorts",
			"push",
			"gracefulAgentExit",
			"destroyTaskPty",
			"killDevServer",
			"runCleanupScript",
			"captureCompletedDiffStats",
			"dumpTaskConversations",
			"reapWorktreeProcesses",
			"removeWorktree",
			"persistTerminalTask",
			"push",
			"notifyStatusChange",
		]);
		expect(result.effects[4]).toMatchObject({
			type: "push",
			message: "taskUpdated",
			view: "shuttingDown",
		});
		// The PTY teardown aborts with a recovery event; the reap (one stubborn foreign
		// process) and the conversation archive (a missing archive) are best-effort.
		expect(result.effects.find((candidate) => candidate.type === "destroyTaskPty")).toMatchObject({
			onError: "abort",
			compensatingEvent: { type: "teardownFailed", runId: "teardown-run" },
		});
		for (const type of ["reapWorktreeProcesses", "dumpTaskConversations"] as const) {
			expect(result.effects.find((candidate) => candidate.type === type), type).not.toMatchObject({ onError: "abort" });
		}
	});

	it("aborts worktree removal during teardown, and on a forced retry, with a recovery event", () => {
		for (const targetStatus of ["completed", "cancelled"] as const) {
			const result = transition(state("in-progress"), {
				type: "moveRequested",
				target: { status: targetStatus, customColumnId: null },
				runId: "teardown-run",
			});

			expect(result.effects.find((candidate) => candidate.type === "removeWorktree"), targetStatus).toMatchObject({
				type: "removeWorktree",
				onError: "abort",
				compensatingEvent: {
					type: "teardownFailed",
					runId: "teardown-run",
				},
			});
		}

		{
			// Retries worktree removal for a forced interrupted teardown.
			const result = transition(state("in-progress", {
				runtime: {
					phase: "tearing-down",
					targetStatus: "completed",
					runId: "failed-run",
				},
			}), {
				type: "moveRequested",
				target: { status: "completed", customColumnId: null },
				runId: "retry-run",
				force: true,
			});

			expect(result.effects.find((candidate) => candidate.type === "removeWorktree")).toMatchObject({
				type: "removeWorktree",
				onError: "abort",
				compensatingEvent: { type: "teardownFailed", runId: "retry-run" },
			});
		}
	});

	it("rejects a guarded move and an invalid CLI transition against the fresh dequeued state", () => {
		const current = state("review-by-user");
		const result = transition(current, {
			type: "moveRequested",
			target: { status: "completed", customColumnId: null },
			guards: { ifStatus: "in-progress" },
		});

		expect(result).toEqual({ next: current, effects: [] });

		// An invalid CLI transition declares a fresh-state rejection.
		const todo = state("todo");
		const cli = transition(todo, {
			type: "moveRequested",
			target: { status: "review-by-user", customColumnId: null },
			enforceAllowedTransition: true,
		});
		expect(cli.next).toBe(todo);
		expect(cli.effects[0]).toMatchObject({
			type: "reject",
			message: expect.stringContaining('Cannot move task from "todo" to "review-by-user"'),
			onError: "abort",
		});
	});

	it("declares task deletion and preparation cancellation in one ordered plan", () => {
		const current = state("in-progress", {
			runtime: {
				phase: "preparing",
				stage: "creating-worktree",
				runId: "delete-run",
				origin: { status: "todo", customColumnId: null },
			},
		});
		const result = transition(current, { type: "deleteRequested" });

		expect(result.effects.map((effect) => effect.type)).toEqual([
			"clearTaskRuntime",
			"cancelPreparationProcesses",
			"releasePorts",
			"push",
			"gracefulAgentExit",
			"destroyTaskPty",
			"killDevServer",
			"runCleanupScript",
			"reapWorktreeProcesses",
			"removeTaskWorkspace",
			"deleteTaskRecord",
			"push",
		]);
		// The slow teardown shows as "Shutting down" at once, as on cancel, so the delete never looks ignored.
		expect(result.effects[3]).toMatchObject({ message: "taskUpdated", view: "shuttingDown" });
		expect(result.effects.find((effect) => effect.type === "runCleanupScript")).toMatchObject({
			allowDerivedPath: true,
		});
		expect(result.effects.find((effect) => effect.type === "removeTaskWorkspace")).toMatchObject({
			allowDerivedPath: true,
		});

		// A running task's delete aborts before cleanup and the record delete when the PTY teardown fails.
		const running = transition(state("in-progress"), { type: "deleteRequested" });
		const types = running.effects.map((candidate) => candidate.type);
		expect(running.effects.find((candidate) => candidate.type === "destroyTaskPty")).toMatchObject({ onError: "abort" });
		expect(types.indexOf("destroyTaskPty")).toBeLessThan(types.indexOf("runCleanupScript"));
		expect(types.indexOf("removeTaskWorkspace")).toBeLessThan(types.indexOf("deleteTaskRecord"));
	});
});

describe("boot runtime reconciliation", () => {
	const facts = (hasWorktree: boolean) => ({
		hasWorktree,
		usesWorktrees: true,
		hasPrIdentity: false,
		peerReviewEnabled: true,
	});

	it("reconciles an interrupted preparation: reverts to To Do unless both the worktree and tmux survived, then persists the probed workspace", () => {
		const table = [
			[false, false, "todo", "idle"],
			[false, true, "todo", "idle"],
			[true, false, "todo", "idle"],
			[true, true, "in-progress", "running"],
		] as const;
		for (const [worktreeExists, terminalAlive, expectedStatus, expectedRuntime] of table) {
			const label = `worktree=${worktreeExists} tmux=${terminalAlive}`;
			const result = transition(state("in-progress", {
				runtime: {
					phase: "preparing",
					stage: "launching-pty",
					runId: "crashed-run",
					origin: { status: "todo", customColumnId: null },
				},
				facts: facts(worktreeExists),
			}), {
				type: "bootObserved",
				reality: { worktreeExists, terminalAlive },
			});

			expect(result.next.column.status, label).toBe(expectedStatus);
			expect(result.next.runtime.phase, label).toBe(expectedRuntime);
			if (expectedStatus === "todo") {
				expect(result.effects[result.effects.length - 1], label).toMatchObject({ type: "push", message: "taskUpdated" });
			}
		}

		{
			// Persists the probed workspace when preparation already launched tmux.
			const current = state("in-progress", {
				runtime: {
					phase: "preparing",
					stage: "launching-pty",
					runId: "crashed-run",
					origin: { status: "todo", customColumnId: null },
				},
				facts: {
					hasWorktree: false,
					usesWorktrees: true,
					hasPrIdentity: false,
					peerReviewEnabled: true,
				},
			});
			const result = transition(current, {
				type: "bootObserved",
				reality: {
					worktreeExists: true,
					terminalAlive: true,
					worktreePath: "/tmp/recovered",
					branchName: "dev3/recovered",
				},
			});

			expect(result.next.runtime.phase).toBe("running");
			expect(result.effects[0]).toMatchObject({
				type: "persistRuntime",
				taskPatch: {
					worktreePath: "/tmp/recovered",
					branchName: "dev3/recovered",
				},
			});
		}
	});

	it("finishes an interrupted teardown for every worktree/tmux combination, aborting if worktree removal fails and removing a plain Operations task's linked worktree only with the fact", () => {
		for (const worktreeExists of [false, true]) {
			for (const terminalAlive of [false, true]) {
				const label = `worktree=${worktreeExists} tmux=${terminalAlive}`;
				const result = transition(state("in-progress", {
					runtime: { phase: "tearing-down", targetStatus: "cancelled", runId: "teardown-crash" },
					facts: facts(worktreeExists),
				}), {
					type: "bootObserved",
					reality: { worktreeExists, terminalAlive },
				});

				expect(result.next.column.status, label).toBe("cancelled");
				expect(result.next.runtime.phase, label).toBe("idle");
				expect(result.effects.some((effect) => effect.type === "persistTerminalTask"), label).toBe(true);
				expect(result.effects.some((effect) => effect.type === "releasePorts"), label).toBe(true);
			}
		}

		const alreadyGone = transition(state("in-progress", {
			runtime: { phase: "tearing-down", targetStatus: "cancelled", runId: "teardown-crash" },
		}), { type: "bootObserved", reality: { worktreeExists: false, terminalAlive: false } });
		expect(alreadyGone.effects.map((effect) => effect.type)).toEqual(["releasePorts", "persistTerminalTask", "push"]);

		const worktreeLeft = transition(state("in-progress", {
			runtime: { phase: "tearing-down", targetStatus: "cancelled", runId: "teardown-crash" },
		}), { type: "bootObserved", reality: { worktreeExists: true, terminalAlive: false } });
		const leftTypes = worktreeLeft.effects.map((effect) => effect.type);
		expect(leftTypes.filter((type) => type === "killDevServer" || type === "releasePorts")).toEqual(["killDevServer", "releasePorts"]);
		expect(worktreeLeft.effects.find((candidate) => candidate.type === "removeWorktree")).toMatchObject({
			type: "removeWorktree",
			onError: "abort",
			compensatingEvent: { type: "teardownFailed", runId: "teardown-crash" },
		});

		{
			// Removes a linked worktree of a plain Operations task when boot recovery finishes its teardown, and only with the fact.
			const resumed = (attachedRepoInFolder: boolean) => transition(state("in-progress", {
				runtime: { phase: "tearing-down", targetStatus: "cancelled", runId: "teardown-crash" },
				facts: { hasWorktree: true, usesWorktrees: false, hasPrIdentity: false, peerReviewEnabled: true, ...(attachedRepoInFolder ? { attachedRepoInFolder } : {}) },
			}), {
				type: "bootObserved",
				reality: { worktreeExists: true, terminalAlive: false },
			}).effects;

			const withFact = resumed(true);
			const types = withFact.map((effect) => effect.type);
			expect(withFact.find((effect) => effect.type === "removeAttachedWorktree")).toMatchObject({ onError: "continue" });
			expect(types.indexOf("reapWorktreeProcesses")).toBeLessThan(types.indexOf("removeAttachedWorktree"));
			expect(types.indexOf("removeAttachedWorktree")).toBeLessThan(types.indexOf("persistTerminalTask"));
			expect(resumed(false).map((effect) => effect.type)).not.toContain("removeAttachedWorktree");
		}
	});
});

// A draft is a task the user explicitly marked unfinished. The rule lives here,
// in the pure transition, because every activation path (Run button, board drag,
// variant spawn, scheduled launch, automation, CLI) funnels through it.
describe("draft tasks cannot be activated", () => {
	const draft = () => state("todo", {
		facts: {
			hasWorktree: false,
			usesWorktrees: true,
			hasPrIdentity: false,
			peerReviewEnabled: true,
			draft: true,
		},
	});

	it("refuses a draft every activation, yet lets it move inside To Do and be deleted; an ordinary To Do task stays activatable", () => {
		for (const target of ["in-progress", "user-questions", "review-by-ai", "review-by-user", "review-by-colleague"] as const) {
			const result = transition(draft(), {
				type: "moveRequested",
				target: { status: target, customColumnId: null },
			});

			expect(result.next.column.status, target).toBe("todo");
			expect(result.next.runtime.phase, target).toBe("idle");
			expect(result.effects, target).toHaveLength(1);
			expect(result.effects[0], target).toMatchObject({
				type: "reject",
				message: expect.stringContaining("draft"),
			});
		}

		const launch = transition(draft(), {
			type: "moveRequested",
			target: { status: "in-progress", customColumnId: null },
			runId: "run-1",
			preparation: {
				launch: { label: "variant", agentId: "builtin-claude", configId: "claude-auto" },
				awaitCompletion: false,
				publishColumn: true,
			},
		});
		expect(launch.next.column.status).toBe("todo");
		expect(launch.effects.map((e) => e.type)).toEqual(["reject"]);

		{
			// Still allows a draft to move inside To Do and be deleted, and leaves an ordinary To Do task activatable.
			const toCustomColumn = transition(draft(), {
				type: "moveRequested",
				target: { customColumnId: "col-1" },
			});
			const deleted = transition(draft(), { type: "deleteRequested" });

			expect(toCustomColumn.effects.some((e) => e.type === "reject")).toBe(false);
			expect(deleted.effects.some((e) => e.type === "reject")).toBe(false);

			const ordinary = transition(state("todo"), {
				type: "moveRequested",
				target: { status: "in-progress", customColumnId: null },
				explicitLaunch: true,
			});
			expect(ordinary.next.column.status).toBe("in-progress");
			expect(ordinary.effects.some((e) => e.type === "prepareTask")).toBe(true);
		}
	});
});

describe("hibernation", () => {
	const active = (overrides: Partial<LifecycleState> = {}) => state("user-questions", overrides);
	const frozen = (overrides: Partial<LifecycleState> = {}) => {
		const base = active(overrides);
		return {
			...base,
			runtime: { phase: "idle" } as const,
			facts: { ...base.facts, hibernated: true },
		};
	};

	it("kills the session, keeps the worktree, records the flag, and never reaps on an inactivity timer", () => {
		const result = transition(active(), { type: "hibernateRequested" });

		expect(result.next.facts.hibernated).toBe(true);
		expect(result.next.column.status).toBe("user-questions");
		expect(result.next.runtime).toEqual({ phase: "idle" });
		expect(result.effects.map((e) => e.type)).toEqual([
			"clearTaskRuntime",
			"gracefulAgentExit",
			"destroyTaskPty",
			"killDevServer",
			"reapWorktreeProcesses",
			"releasePorts",
			"persistRuntime",
			"push",
		]);
		// Nothing may remove the worktree or run the cleanup script.
		expect(result.effects.map((e) => e.type)).not.toContain("removeWorktree");
		expect(result.effects.map((e) => e.type)).not.toContain("runCleanupScript");
		// Aborts the freeze if the terminal tree cannot be confirmed gone.
		expect(result.effects.find((e) => e.type === "destroyTaskPty")?.onError).toBe("abort");

		{
			// Never reaps unrelated worktree processes on an inactivity timer.
			const result = transition(active(), {
				type: "hibernateRequested", inactivity: { lastActivityAt: 1, timeoutMinutes: 60 },
			});
			expect(result.next.facts.hibernated).toBe(true);
			expect(result.effects.map(effect => effect.type)).toContain("destroyTaskPty");
			expect(result.effects.map(effect => effect.type)).not.toContain("reapWorktreeProcesses");
		}
		{
			// Restart terminals ends only tmux children: an IDE terminal in the worktree survives.
			const result = transition(active(), { type: "hibernateRequested", forTerminalRestart: true });
			expect(result.next.facts.hibernated).toBe(true);
			expect(result.effects.map(effect => effect.type)).toContain("destroyTaskPty");
			expect(result.effects.map(effect => effect.type)).not.toContain("reapWorktreeProcesses");
		}
	});

	it("refuses every column change while hibernated, an automation's included, but still lets the task be completed", () => {
		const result = transition(frozen(), {
			type: "moveRequested",
			target: { status: "in-progress", customColumnId: null },
		});

		expect(result.next.column.status).toBe("user-questions");
		expect(result.effects).toMatchObject([{ type: "reject" }]);

		const automation = transition(frozen(), {
			type: "moveRequested",
			target: { status: "review-by-colleague" },
			cause: "pr-promotion",
		});
		expect(automation.effects).toMatchObject([{ type: "reject" }]);

		{
			// Still lets a hibernated task be completed.
			const result = transition(frozen(), {
				type: "moveRequested",
				target: { status: "completed", customColumnId: null },
			});

			expect(result.next.column.status).toBe("completed");
			expect(result.next.facts.hibernated).toBe(false);
			expect(result.effects.map((e) => e.type)).toContain("removeWorktree");
		}
	});
});
