import { describe, expect, it } from "vitest";
import { LAUNCH_REQUIRES_EXPLICIT_START_ERROR, RESET_CONSENT_STALE_ERROR, RESET_REQUIRES_CONSENT_ERROR, type TaskResetConsent, type TaskStatus } from "../../../shared/types";
import type { LifecycleEvent, LifecycleState } from "../events";
import { transition } from "../machine";

const PATH = "/wt/c1c1c1c1/worktree";
const STARTED = "2026-09-25T10:00:00.000Z";
const CONSENT = { worktreePath: PATH, lifecycleStartedAt: STARTED, attachedRepo: null, approvedAttachedRepo: null };

function state(status: TaskStatus, overrides: Partial<LifecycleState["facts"]> = {}, runtime?: LifecycleState["runtime"]): LifecycleState {
	const clean = status === "todo" || status === "completed" || status === "cancelled";
	return {
		column: { status, customColumnId: null },
		runtime: runtime ?? { phase: clean ? "idle" : "running" },
		facts: {
			hasWorktree: !clean,
			worktreePath: clean ? null : PATH,
			lifecycleStartedAt: clean ? null : STARTED,
			usesWorktrees: true,
			hasPrIdentity: false,
			peerReviewEnabled: true,
			...overrides,
		},
	};
}

const types = (effects: { type: string }[]) => effects.map((effect) => effect.type);
const rejection = (effects: { type: string; message?: string }[]) => effects.find((e) => e.type === "reject")?.message;
const reset = (consent: TaskResetConsent = CONSENT): LifecycleEvent => ({ type: "resetRequested", consent });

describe("plain moves to To Do never destroy a run (T1, T2, T17c)", () => {
	it("every active column → todo is refused, with and without force, a hibernated one included", () => {
		for (const status of ["in-progress", "user-questions", "review-by-user", "review-by-ai", "review-by-colleague"] as const) {
			for (const force of [false, true]) {
				const result = transition(state(status), { type: "moveRequested", target: { status: "todo" }, force });
				expect(rejection(result.effects), `${status} force=${force}`).toBe(RESET_REQUIRES_CONSENT_ERROR);
				expect(types(result.effects), `${status} force=${force}`).not.toContain("destroyTaskPty");
			}
		}

		{
			// A hibernated active task gets the reset refusal, not a silent move.
			const result = transition(state("review-by-user", { hibernated: true }), { type: "moveRequested", target: { status: "todo" } });
			expect(rejection(result.effects)).toBe(RESET_REQUIRES_CONSENT_ERROR);
		}
	});
});

describe("a To Do task starts only from an explicit launch (B1, T3)", () => {
	it("refuses a bare move — what every hook sends, into user-questions too", () => {
		const result = transition(state("todo"), { type: "moveRequested", target: { status: "in-progress" }, guards: { ifStatusNot: "review-by-ai" } });
		expect(rejection(result.effects)).toBe(LAUNCH_REQUIRES_EXPLICIT_START_ERROR);
		expect(types(result.effects)).not.toContain("prepareTask");
		// A bare move into user-questions too (Claude StopFailure, PermissionRequest).
		const questions = transition(state("todo"), { type: "moveRequested", target: { status: "user-questions" }, force: true });
		expect(rejection(questions.effects)).toBe(LAUNCH_REQUIRES_EXPLICIT_START_ERROR);
	});
});

describe("resetRequested (T8–T10)", () => {
	it("runs the cancellation teardown in its order, then ONE final write, and lands in To Do", () => {
		const result = transition(state("in-progress"), reset());
		expect(types(result.effects)).toEqual([
			"clearTaskRuntime",
			"releasePorts",
			"push",
			"gracefulAgentExit",
			"destroyTaskPty",
			"killDevServer",
			"runCleanupScript",
			"dumpTaskConversations",
			"reapWorktreeProcesses",
			"resetWorktree",
			"persistResetTask",
			"push",
			"notifyStatusChange",
		]);
		const abortPoints = result.effects.filter((e) => e.onError === "abort").map((e) => e.type);
		expect(abortPoints).toEqual(["destroyTaskPty", "resetWorktree", "persistResetTask"]);
		for (const type of abortPoints) {
			expect(result.effects.find((e) => e.type === type)?.compensatingEvent?.type).toBe("resetFailed");
		}
		// Nothing but the final write touches the status: no persisted marker (Option B).
		expect(types(result.effects)).not.toContain("persistRuntime");
		expect(types(result.effects)).not.toContain("persistColumn");
		expect(result.next.column).toEqual({ status: "todo", customColumnId: null });
	});

	it("refuses a consent from an earlier run at the same path, an absent anchor, or a different path (T9)", () => {
		const relaunched = state("in-progress", { lifecycleStartedAt: "2026-09-25T12:00:00.000Z" });
		const result = transition(relaunched, reset());
		expect(rejection(result.effects)).toBe(RESET_CONSENT_STALE_ERROR);
		expect(types(result.effects)).not.toContain("destroyTaskPty");
		// Present → absent and a different path are stale too.
		expect(rejection(transition(state("user-questions", { lifecycleStartedAt: null }), reset()).effects)).toBe(RESET_CONSENT_STALE_ERROR);
		expect(rejection(transition(state("in-progress", { worktreePath: "/elsewhere" }), reset()).effects)).toBe(RESET_CONSENT_STALE_ERROR);
	});
});

// C1 (Seq 2003 review 2003-011): a preparation that failed because createWorktree
// REFUSED to reclaim a leftover holding work must not clean that leftover up.
describe("preparationFailed after a reclaim refusal keeps the workspace", () => {
	const preparing = state("in-progress", { hasWorktree: false, worktreePath: null }, {
		phase: "preparing", stage: "creating-worktree", runId: "r1", origin: { status: "todo", customColumnId: null },
	});

	it("runs no cleanup script, no reaper and no removeWorktree", () => {
		const result = transition(preparing, { type: "preparationFailed", runId: "r1", error: "refused", preserveWorkspace: true });
		expect(types(result.effects)).not.toContain("removeWorktree");
		expect(types(result.effects)).not.toContain("runCleanupScript");
		expect(types(result.effects)).not.toContain("reapWorktreeProcesses");
		expect(types(result.effects)).toContain("persistPreparationFailure");
		expect(result.next.column.status).toBe("todo");
	});
});
