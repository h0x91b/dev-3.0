import { DEV3_AGENT_ID } from "../../shared/dev3-agent";
import { compareTaskSortRank, isTaskAgentless, isTaskDisconnected, isTaskWorking, taskAgentSessionLooksLive, titleFromDescription, extractRepoName, getPrimaryStopTarget, normalizeProjectName, buildTaskDialogSubject, taskCompletesManually, withPresetPrompt, withoutPresetPrompt } from "../../shared/types";
import type { Project, Task } from "../../shared/types";

// ---- hexToRgb ----

// ---- titleFromDescription ----

describe("titleFromDescription", () => {
	it("truncates long text at word boundary with ellipsis", () => {
		const words = "word ".repeat(20).trim(); // 99 chars
		const result = titleFromDescription(words, 50);
		expect(result.endsWith("\u2026")).toBe(true);
		expect(result.length).toBeLessThanOrEqual(51); // 50 + ellipsis
		// Should cut at a space boundary
		expect(result.slice(0, -1).endsWith(" ")).toBe(false);
	});
});

// ---- extractRepoName ----

describe("extractRepoName", () => {
	it("handles trailing slashes", () => {
		expect(extractRepoName("https://github.com/user/my-repo/")).toBe("my-repo");
	});
});

// ---- Constants: ALL_STATUSES ----

// ---- Constants: ACTIVE_STATUSES ----

describe("getPrimaryStopTarget", () => {
	// #2127: a coordinator, an audit and a review of someone else's PR have no diff to review.
	it.each(["coordinator", "pr-review", "board-cleanup"] as const)(
		"skips automatic review for a %s task", (taskType) => {
			expect(getPrimaryStopTarget(true, taskType)).toBe("review-by-user");
		},
	);
});

// ---- Constants: STATUS_LABELS ----

// ---- Constants: STATUS_COLORS ----

// ---- Constants: STATUS_COLORS_LIGHT ----

// ---- Constants: DEFAULT_AGENTS ----

// ---- Constants: DEFAULT_EXTERNAL_APPS ----

// ---- Constants: LABEL_COLORS ----

// ---- formatStatus ----

// ---- isBuiltinOpsProject / orderProjectsForDisplay ----

describe("normalizeProjectName", () => {
	it("rejects blank input so a rename can never empty the board label", () => {
		expect(normalizeProjectName("")).toBeNull();
		expect(normalizeProjectName("   ")).toBeNull();
		expect(normalizeProjectName("\t\n")).toBeNull();
	});
});

// ---- buildTaskDialogSubject ----

describe("buildTaskDialogSubject", () => {
	const makeTask = (overrides?: Partial<Task>): Task =>
		({
			id: "task-1",
			seq: 42,
			projectId: "p1",
			title: "Fix the thing",
			description: "raw request",
			status: "review-by-user",
			baseBranch: "main",
			worktreePath: "/wt",
			branchName: "fix/thing",
			groupId: null,
			variantIndex: null,
			agentId: null,
			configId: null,
			createdAt: "",
			updatedAt: "",
			...overrides,
		}) as Task;

	const makeProject = (overrides?: Partial<Project>): Project =>
		({
			id: "p1",
			name: "dev-3.0",
			path: "/repo",
			setupScript: "",
			devScript: "",
			cleanupScript: "",
			defaultBaseBranch: "main",
			createdAt: "",
			...overrides,
		}) as Project;

	it("says the folder is kept only for a task that shares a gitless project's folder", () => {
		const gitless = makeProject({ gitWorkflow: false });
		expect(buildTaskDialogSubject(makeTask(), gitless).keepsFolder).toBe(true);
		expect(buildTaskDialogSubject(makeTask({ ownWorktree: true }), gitless).keepsFolder).toBe(false);
	});

	it("flags a task whose attached repo lies in its own folder", () => {
		const virtual = makeProject({ kind: "virtual" });
		const inFolder = makeTask({ worktreePath: "/ops/s/ab/work", attachedRepo: "/ops/s/ab/work/wt" });
		expect(buildTaskDialogSubject(inFolder, virtual)).toMatchObject({ attachedRepoInFolder: true, attachedRepo: "/ops/s/ab/work/wt" });
		expect(buildTaskDialogSubject(makeTask({ worktreePath: "/ops/s/ab/work", attachedRepo: "/repo" }), virtual)).not.toHaveProperty("attachedRepoInFolder");
	});
});

describe("taskSortRank / compareTaskSortRank", () => {
	const t = (priority: Task["priority"], hibernated?: boolean) => ({ priority, hibernated });

	it("sinks a hibernated P0 below a live P4", () => {
		expect(compareTaskSortRank(t("P0", true), t("P4"))).toBeGreaterThan(0);
	});

	// A lift would advertise an agent that is not there.
	it("drops the lift while the coordinator is parked or its session died", () => {
		const hibernated = { priority: "P3" as const, taskType: "coordinator" as const, hibernated: true };
		expect(compareTaskSortRank(hibernated, t("P4"))).toBeGreaterThan(0);
		const disconnected = {
			priority: "P3" as const,
			taskType: "coordinator" as const,
			status: "in-progress" as const,
			worktreePath: "/wt",
			runtimeState: { runtime: "idle" as const, updatedAt: 1 },
		};
		expect(compareTaskSortRank(disconnected, t("P4"))).toBeGreaterThan(0);
	});
});

describe("task type", () => {
	// The two stored types are deliberately not equally loud.
	it("gives a PR review none of the coordinator's powers", () => {
		expect(taskCompletesManually({ taskType: "pr-review" })).toBe(false);
		expect(compareTaskSortRank({ priority: "P3", taskType: "pr-review" }, { priority: "P0" }))
			.toBeGreaterThan(0);
	});
});

describe("preset prompt preambles", () => {
	const prompt = "You are the COORDINATOR.";

	it("does not mistake the user's own divider for the boundary", () => {
		const built = withPresetPrompt("first\n\n---\n\nsecond", prompt);
		expect(withoutPresetPrompt(built, prompt)).toBe("first\n\n---\n\nsecond");
	});

	// The strip runs over text a human owns, so every one of these guards a
	// character of THEIR words, not the shape of our own output.
	it("returns everything after the preamble when the user deleted the divider", () => {
		expect(withoutPresetPrompt(`${prompt}\n\nmy words survive`, prompt)).toBe("\n\nmy words survive");
	});

	it("removes nothing at all when the preamble itself was hand-edited", () => {
		const edited = "You are the BOSS.\n\n---\n\nmy words";
		expect(withoutPresetPrompt(edited, prompt)).toBe(edited);
	});
});

describe("isTaskDisconnected — a session that died with the app", () => {
	const dead = (over: Partial<Task> = {}): Partial<Task> => ({
		status: "in-progress",
		worktreePath: "/wt",
		runtimeState: { runtime: "idle", updatedAt: 1 },
		...over,
	});

	it("leaves a running task alone", () => {
		expect(isTaskDisconnected(dead({ runtimeState: { runtime: "running", updatedAt: 1 } }))).toBe(false);
	});

	it("never doubles up with hibernation, drafts, preparation or teardown", () => {
		expect(isTaskDisconnected(dead({ hibernated: true }))).toBe(false);
		expect(isTaskDisconnected(dead({ draft: true }))).toBe(false);
		expect(isTaskDisconnected(dead({ preparing: true }))).toBe(false);
		expect(isTaskDisconnected(dead({ shuttingDown: true }))).toBe(false);
	});

	it("never calls a dev3 task disconnected, even after an older build's boot marked it idle", () => {
		expect(isTaskDisconnected(dead({ agentId: DEV3_AGENT_ID }))).toBe(false);
		expect(isTaskDisconnected(dead({ agentId: "builtin-claude" }))).toBe(true);
	});
});

describe("isTaskAgentExited / isTaskAgentless — a terminal that outlived its agent", () => {
	const exited = (over: Partial<Task> = {}): Partial<Task> => ({
		status: "in-progress",
		worktreePath: "/wt",
		runtimeState: { runtime: "running", updatedAt: 1 },
		agentExitedAt: "2026-11-13T10:00:00.000Z",
		...over,
	});

	it("never counts a task whose dev3 chat is primary as agentless, whatever its terminal did", () => {
		expect(isTaskAgentless(exited({ primaryChatId: "c1" }))).toBe(false);
		const gone = exited({ agentExitedAt: undefined, runtimeState: { runtime: "idle", updatedAt: 1 } });
		expect(isTaskAgentless(gone)).toBe(true);
		expect(isTaskAgentless({ ...gone, primaryChatId: "c1" })).toBe(false);
		expect(isTaskWorking({ ...gone, primaryChatId: "c1" })).toBe(true);
	});
});

describe("taskAgentSessionLooksLive — is there an agent that would miss a description edit", () => {
	const live = (over: Partial<Task> = {}): Partial<Task> => ({
		status: "in-progress",
		worktreePath: "/wt",
		runtimeState: { runtime: "running", updatedAt: 1 },
		...over,
	});

	it("says nothing is live before the launch that will read the description", () => {
		expect(taskAgentSessionLooksLive(live({ status: "todo" }))).toBe(false);
		expect(taskAgentSessionLooksLive(live({ worktreePath: null }))).toBe(false);
		expect(taskAgentSessionLooksLive(live({ draft: true }))).toBe(false);
		expect(taskAgentSessionLooksLive(live({ preparing: true }))).toBe(false);
	});

	it("treats a task whose runtime was never persisted as live, same as the sort bands do", () => {
		expect(taskAgentSessionLooksLive(live({ runtimeState: undefined }))).toBe(true);
	});
});

// ---- Space helpers ----

describe("isTaskWorking — an agent is working on the task right now", () => {
	const working = (over: Partial<Task> = {}): Partial<Task> => ({
		status: "in-progress",
		worktreePath: "/wt",
		runtimeState: { runtime: "running", updatedAt: 1 },
		...over,
	});

	it("is false for a hibernated task still stored in a working column", () => {
		expect(isTaskWorking(working({ hibernated: true }))).toBe(false);
		expect(isTaskWorking(working({ status: "review-by-ai", hibernated: true }))).toBe(false);
	});

	it("is false while the task is shutting down", () => {
		expect(isTaskWorking(working({ shuttingDown: true }))).toBe(false);
	});

	it("is false when the agent exited or the terminal disconnected", () => {
		expect(isTaskWorking(working({ agentExitedAt: "2026-11-13T10:00:00.000Z" }))).toBe(false);
		expect(isTaskWorking(working({ runtimeState: { runtime: "idle", updatedAt: 1 } }))).toBe(false);
	});
});
