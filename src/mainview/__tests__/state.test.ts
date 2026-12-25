import { reducer, initialState, routeAfterTaskClosed, taskOpenRoute } from "../state";
import type { Route } from "../state";
import type { TaskInlineDiffRequest } from "../components/task-inline-diff";
import type { AppState } from "../state";
import type { Project, Task } from "../../shared/types";

const mockProject: Project = {
	id: "p1",
	name: "Test Project",
	path: "/tmp/test",
	setupScript: "",
	devScript: "",
	cleanupScript: "",
	defaultBaseBranch: "main",
	createdAt: "2025-01-01T00:00:00Z",
};

const mockTask: Task = {
	id: "t1",
	seq: 1,
	projectId: "p1",
	title: "Test Task",
	description: "Test Task",
	status: "todo",
	baseBranch: "main",
	worktreePath: null,
	branchName: null,
	groupId: null,
	variantIndex: null,
	agentId: null,
	configId: null,
	createdAt: "2025-01-01T00:00:00Z",
	updatedAt: "2025-01-01T00:00:00Z",
};

/** `initialState` with p1's board on screen — the store only takes tasks of the board in view. */
const boardState: AppState = {
	...initialState,
	route: { screen: "project", projectId: "p1" },
};

describe("reducer", () => {
	it("navigate: clears tasks from the previous project immediately", () => {
		const state: AppState = {
			...initialState,
			route: { screen: "project", projectId: "p1" },
			currentProjectTasks: [mockTask],
		};

		const next = reducer(state, {
			type: "navigate",
			route: { screen: "project", projectId: "p2" },
		});

		expect(next.currentProjectTasks).toEqual([]);
	});

	it("history navigation: clears tasks when crossing project boundaries", () => {
		const taskForSecondProject = { ...mockTask, id: "t2", projectId: "p2" };
		const secondProjectRoute = { screen: "project" as const, projectId: "p2" };
		const state: AppState = {
			...initialState,
			route: secondProjectRoute,
			routeHistory: [{ screen: "project", projectId: "p1" }, secondProjectRoute],
			historyIndex: 1,
			currentProjectTasks: [taskForSecondProject],
		};

		const previousProject = reducer(state, { type: "goBack" });
		expect(previousProject.currentProjectTasks).toEqual([]);

		const nextProject = reducer(
			{ ...previousProject, currentProjectTasks: [mockTask] },
			{ type: "goForward" },
		);
		expect(nextProject.currentProjectTasks).toEqual([]);
	});

	it("navigate: pushes to routeHistory and advances historyIndex", () => {
		const next = reducer(initialState, {
			type: "navigate",
			route: { screen: "settings" },
		});
		expect(next.routeHistory).toEqual([
			{ screen: "dashboard" },
			{ screen: "settings" },
		]);
		expect(next.historyIndex).toBe(1);
	});

	it("navigate: truncates forward history when navigating from middle of stack", () => {
		let state = initialState;
		state = reducer(state, { type: "navigate", route: { screen: "settings" } });
		state = reducer(state, { type: "navigate", route: { screen: "changelog" } });
		// Go back to settings
		state = reducer(state, { type: "goBack" });
		expect(state.route).toEqual({ screen: "settings" });
		// Navigate somewhere new — forward history (changelog) should be gone
		state = reducer(state, { type: "navigate", route: { screen: "dashboard" } });
		expect(state.routeHistory).toEqual([
			{ screen: "dashboard" },
			{ screen: "settings" },
			{ screen: "dashboard" },
		]);
		expect(state.historyIndex).toBe(2);
	});

	it("goBack: moves to previous route", () => {
		let state = reducer(initialState, {
			type: "navigate",
			route: { screen: "settings" },
		});
		state = reducer(state, { type: "goBack" });
		expect(state.route).toEqual({ screen: "dashboard" });
		expect(state.historyIndex).toBe(0);
		// History stack stays intact
		expect(state.routeHistory).toEqual([
			{ screen: "dashboard" },
			{ screen: "settings" },
		]);
	});

	it("navigate with replace: overwrites the current entry, so Back skips it", () => {
		let state = reducer(initialState, { type: "navigate", route: { screen: "project", projectId: "p1" } });
		state = reducer(state, { type: "navigate", route: { screen: "project-terminal", projectId: "p1" } });
		state = reducer(state, { type: "navigate", route: { screen: "project", projectId: "p1" }, replace: true });
		expect(state.route).toEqual({ screen: "project", projectId: "p1" });
		// The board it came from is the entry before: collapse onto it, no doubled entry and no Forward to Repo.
		expect(state.routeHistory).toEqual([{ screen: "dashboard" }, { screen: "project", projectId: "p1" }]);
		expect(state.historyIndex).toBe(1);
		state = reducer(state, { type: "goBack" });
		expect(state.route).toEqual({ screen: "dashboard" });
	});

	it("navigate: clears bell when opening task terminal", () => {
		const bellCounts = new Map([["t1", 3]]);
		const state: AppState = {
			...initialState,
			bellCounts,
		};
		const next = reducer(state, {
			type: "navigate",
			route: { screen: "task", projectId: "p1", taskId: "t1" },
		});
		expect(next.bellCounts.has("t1")).toBe(false);
	});

	it("navigate: does not clear bell for unrelated task", () => {
		const bellCounts = new Map([["t2", 1]]);
		const state: AppState = {
			...initialState,
			bellCounts,
		};
		const next = reducer(state, {
			type: "navigate",
			route: { screen: "task", projectId: "p1", taskId: "t1" },
		});
		expect(next.bellCounts.get("t2")).toBe(1);
	});

	it("reorderProjects: reorders by project id and keeps omitted projects at the end", () => {
		const p2 = { ...mockProject, id: "p2", name: "Second", path: "/tmp/second" };
		const p3 = { ...mockProject, id: "p3", name: "Third", path: "/tmp/third" };
		const state: AppState = {
			...initialState,
			projects: [mockProject, p2, p3],
		};

		const next = reducer(state, {
			type: "reorderProjects",
			projectIds: ["p2", "p1"],
		});

		expect(next.projects.map((project) => project.id)).toEqual(["p2", "p1", "p3"]);
	});

	it("a reload of the board keeps finished tasks already loaded whole, and descriptions fill the remaining cards", () => {
		const whole: Task = { ...mockTask, id: "opened", projectId: "p1", status: "completed", description: "whole" };
		const card = (id: string): Task => ({ ...whole, id, description: "", cardOnly: "bare" });
		let state = reducer({ ...initialState, route: { screen: "project", projectId: "p1" } }, { type: "setTasks", projectId: "p1", tasks: [card("opened"), card("other")] });
		state = reducer(state, { type: "updateTask", task: whole });
		state = reducer(state, { type: "setTasks", projectId: "p1", tasks: [card("opened"), card("other")] });
		state = reducer(state, { type: "setFinishedDescriptions", projectId: "p1", descriptions: { opened: "ignored", other: "text" } });
		for (const list of [state.currentProjectTasks, state.taskSnapshots.p1]) {
			expect(list).toEqual([whole, { ...card("other"), description: "text", cardOnly: "described" }]);
		}
	});

	it("setTasks: ignores a late response from a different project", () => {
		const taskForCurrentProject = { ...mockTask, id: "t2", projectId: "p2" };
		const state: AppState = {
			...initialState,
			route: { screen: "project", projectId: "p2" },
			currentProjectTasks: [taskForCurrentProject],
		};

		const next = reducer(state, {
			type: "setTasks",
			projectId: "p1",
			tasks: [mockTask],
		});

		expect(next.currentProjectTasks).toBe(state.currentProjectTasks);
	});

	it("updateTask: updates matching task", () => {
		const state: AppState = {
			...initialState,
			currentProjectTasks: [mockTask],
		};
		const updated = { ...mockTask, title: "Updated" };
		const next = reducer(state, { type: "updateTask", task: updated });
		expect(next.currentProjectTasks[0].title).toBe("Updated");
	});

	it("updateTask: ignores new task from a different project", () => {
		const foreignTask: Task = { ...mockTask, id: "t-other", projectId: "p-other" };
		const state: AppState = {
			...initialState,
			route: { screen: "project", projectId: "p1" },
			currentProjectTasks: [mockTask],
		};
		const next = reducer(state, { type: "updateTask", task: foreignTask });
		expect(next.currentProjectTasks).toHaveLength(1);
	});

	it("addTask: skips duplicate by id", () => {
		const state: AppState = {
			...initialState,
			currentProjectTasks: [mockTask],
		};
		const next = reducer(state, {
			type: "addTask",
			task: { ...mockTask, title: "Updated title" },
		});
		expect(next).toBe(state);
		expect(next.currentProjectTasks).toHaveLength(1);
	});

	// ---- cross-project leak: the store holds ONE board's tasks ----
	// Cmd+N on A's board, pick project B in the modal, Launch: B's card used to
	// land on A's board until the next fetch. Every appending branch must refuse
	// a task from a project this board does not show.

	it("addTask: drops a task created into another project", () => {
		const foreign: Task = { ...mockTask, id: "t-b", projectId: "p2" };
		const state: AppState = { ...boardState, currentProjectTasks: [mockTask] };
		const next = reducer(state, { type: "addTask", task: foreign });
		expect(next).toBe(state);
	});

	it("addTask: drops a late response for the board the user just left", () => {
		// createTask resolves after the user switched from p1 to p2.
		const state: AppState = { ...initialState, route: { screen: "project", projectId: "p2" } };
		const next = reducer(state, { type: "addTask", task: mockTask });
		expect(next.currentProjectTasks).toHaveLength(0);
	});

	it("addTask: keeps a task of a member project on a space board", () => {
		const state: AppState = {
			...initialState,
			route: { screen: "project", projectId: "p1", spaceId: "s1" },
		};
		const next = reducer(state, { type: "addTask", task: { ...mockTask, id: "t-b", projectId: "p2" } });
		expect(next.currentProjectTasks).toHaveLength(1);
	});

	it("spawnVariants: drops variants of a task belonging to another project", () => {
		const state: AppState = { ...boardState, currentProjectTasks: [mockTask] };
		const foreignSource: Task = { ...mockTask, id: "t-b", projectId: "p2" };
		const variant: Task = { ...foreignSource, id: "v-b", status: "in-progress", groupId: "g1", variantIndex: 1 };
		const next = reducer(state, {
			type: "spawnVariants",
			sourceTaskId: foreignSource.id,
			variants: [variant],
		});
		expect(next).toBe(state);
		expect(next.currentProjectTasks).toEqual([mockTask]);
	});

	it("removeTask: scoped to another project is a no-op for the shown board (move-sync guard)", () => {
		// A `taskRemoved` for the SOURCE project must not strip the freshly-added
		// card from a window viewing the TARGET (same task id, different board).
		const state: AppState = {
			...initialState,
			route: { screen: "project", projectId: "p2" },
			currentProjectTasks: [mockTask],
		};
		const next = reducer(state, { type: "removeTask", taskId: "t1", projectId: "p1" });
		expect(next).toBe(state);
		expect(next.currentProjectTasks).toEqual([mockTask]);
	});

	it("addProject: replaces existing project with the same normalized path", () => {
		const state: AppState = {
			...initialState,
			projects: [mockProject],
		};
		const duplicatePathProject: Project = {
			...mockProject,
			id: "p2",
			path: "/tmp/test/",
			name: "Renamed Project",
		};

		const next = reducer(state, {
			type: "addProject",
			project: duplicatePathProject,
		});

		expect(next.projects).toEqual([duplicatePathProject]);
	});

	it("spawnVariants: removes source task and adds variants", () => {
		const state: AppState = {
			...boardState,
			currentProjectTasks: [mockTask],
		};
		const variant1: Task = {
			...mockTask,
			id: "v1",
			status: "in-progress",
			groupId: "g1",
			variantIndex: 1,
			agentId: "builtin-claude",
			configId: "claude-default",
		};
		const variant2: Task = {
			...mockTask,
			id: "v2",
			status: "in-progress",
			groupId: "g1",
			variantIndex: 2,
			agentId: "builtin-gemini",
			configId: "gemini-default",
		};
		const next = reducer(state, {
			type: "spawnVariants",
			sourceTaskId: "t1",
			variants: [variant1, variant2],
		});
		expect(next.currentProjectTasks).toHaveLength(2);
		expect(next.currentProjectTasks.find((t) => t.id === "t1")).toBeUndefined();
		expect(next.currentProjectTasks[0].id).toBe("v1");
		expect(next.currentProjectTasks[1].id).toBe("v2");
	});

	it("spawnVariants: deduplicates variants already added by pushMessage race", () => {
		// Simulate the race: updateTask (from pushMessage) adds variant BEFORE
		// spawnVariants action arrives. The reducer must not duplicate it.
		const variant1: Task = {
			...mockTask,
			id: "v1",
			status: "in-progress",
			groupId: "g1",
			variantIndex: 1,
			agentId: "builtin-claude",
			configId: "claude-default",
		};
		const state: AppState = {
			...boardState,
			// Source task + variant already added by updateTask push
			currentProjectTasks: [mockTask, variant1],
		};
		const next = reducer(state, {
			type: "spawnVariants",
			sourceTaskId: "t1",
			variants: [variant1],
		});
		expect(next.currentProjectTasks).toHaveLength(1);
		expect(next.currentProjectTasks[0].id).toBe("v1");
	});

	// ---- addAttempts ----

	it("addAttempts: adds new attempts and updates source task", () => {
		const sourceTask: Task = {
			...mockTask,
			status: "in-progress",
			worktreePath: "/tmp/wt",
			branchName: "feat/test",
		};
		const state: AppState = {
			...boardState,
			currentProjectTasks: [sourceTask],
		};
		const updatedSource: Task = {
			...sourceTask,
			groupId: "g1",
			variantIndex: 1,
		};
		const attempt: Task = {
			...mockTask,
			id: "a1",
			status: "in-progress",
			groupId: "g1",
			variantIndex: 2,
			agentId: "builtin-claude",
			configId: "claude-default",
		};
		const next = reducer(state, {
			type: "addAttempts",
			sourceTaskId: "t1",
			newAttempts: [attempt],
			updatedSource,
		});
		expect(next.currentProjectTasks).toHaveLength(2);
		expect(next.currentProjectTasks.find((t) => t.id === "t1")?.groupId).toBe("g1");
		expect(next.currentProjectTasks.find((t) => t.id === "a1")).toBeDefined();
	});

	it("addAttempts: deduplicates attempts already added by pushMessage race", () => {
		const sourceTask: Task = {
			...mockTask,
			status: "in-progress",
			groupId: "g1",
			variantIndex: 1,
		};
		const attempt: Task = {
			...mockTask,
			id: "a1",
			status: "in-progress",
			groupId: "g1",
			variantIndex: 2,
		};
		const state: AppState = {
			...boardState,
			currentProjectTasks: [sourceTask, attempt],
		};
		const next = reducer(state, {
			type: "addAttempts",
			sourceTaskId: "t1",
			newAttempts: [attempt],
			updatedSource: sourceTask,
		});
		expect(next.currentProjectTasks).toHaveLength(2);
	});

	// ---- questions badge ----

	it("updateTask: a task leaving User questions takes its questions badge back off", () => {
		const asking = { ...mockTask, id: "t1", status: "user-questions" as const };
		let state = reducer(boardState, { type: "addBell", taskId: "t1", reason: "Waiting for your answer", source: "question" });
		state = reducer(state, { type: "addBell", taskId: "t1", reason: "Waiting for your answer", source: "question" });
		state = reducer(state, { type: "updateTask", task: asking });
		expect(state.bellCounts.get("t1")).toBe(2);

		state = reducer(state, { type: "updateTask", task: { ...asking, status: "in-progress" } });
		expect(state.bellCounts.has("t1")).toBe(false);
		expect(state.bellReasons.has("t1")).toBe(false);
		expect(state.questionBells.has("t1")).toBe(false);
	});

	// ---- addBell ----

	it("addBell: suppressed when viewing task terminal", () => {
		const state: AppState = {
			...initialState,
			route: { screen: "task", projectId: "p1", taskId: "t1" },
		};
		const next = reducer(state, { type: "addBell", taskId: "t1" });
		expect(next).toBe(state);
		expect(next.bellCounts.size).toBe(0);
	});

	it("addBell: not suppressed when viewing a different task", () => {
		const state: AppState = {
			...initialState,
			route: { screen: "task", projectId: "p1", taskId: "t2" },
		};
		const next = reducer(state, { type: "addBell", taskId: "t1" });
		expect(next.bellCounts.get("t1")).toBe(1);
	});

	// ---- clearBell ----

	it("removeBellReason: drops only that reason and one count", () => {
		const state: AppState = {
			...initialState,
			bellCounts: new Map([["t1", 2]]),
			bellReasons: new Map([["t1", ["Agent needs input", "Branch merged"]]]),
		};
		const next = reducer(state, { type: "removeBellReason", taskId: "t1", reason: "Branch merged" });
		expect(next.bellCounts.get("t1")).toBe(1);
		expect(next.bellReasons.get("t1")).toEqual(["Agent needs input"]);
	});

	// ---- addBell with reason (dev3 attention) ----

	it("addBell: forced attention bypasses suppression for the focused task", () => {
		const state: AppState = {
			...initialState,
			route: { screen: "task", projectId: "p1", taskId: "t1" },
		};
		const next = reducer(state, { type: "addBell", taskId: "t1", reason: "Overflow", force: true });
		expect(next.bellCounts.get("t1")).toBe(1);
		expect(next.bellReasons.get("t1")).toEqual(["Overflow"]);
	});

	// ---- setPorts ----

	// ---- clearPorts ----

	// ---- setResourceUsage ----

	// ---- clearResourceUsage ----
});

describe("routeAfterTaskClosed", () => {
	it("fullscreen open-mode: a full-page task view returns to the Kanban board (no split task list)", () => {
		expect(routeAfterTaskClosed({ screen: "task", projectId: "p1", taskId: "t9" }, "t9", "fullscreen")).toEqual({
			screen: "project",
			projectId: "p1",
		});
	});

	it("returns null when viewing a different task", () => {
		expect(routeAfterTaskClosed({ screen: "task", projectId: "p1", taskId: "other" }, "t9", "fullscreen")).toBeNull();
		expect(
			routeAfterTaskClosed({ screen: "project", projectId: "p1", activeTaskId: "other" }, "t9", "split"),
		).toBeNull();
	});
});

describe("inline diff as a history step", () => {
	const board: Route = { screen: "project", projectId: "p1" };
	const taskRoute: Route = { screen: "task", projectId: "p1", taskId: "t1" };
	const request: TaskInlineDiffRequest = { mode: "branch", compareLabel: "origin/main" };

	function onTask(): AppState {
		let state = reducer(initialState, { type: "navigate", route: board });
		state = reducer(state, { type: "navigate", route: taskRoute });
		return state;
	}

	it("openTaskDiff pushes a step, so Back returns to the task and Forward to the diff", () => {
		const opened = reducer(onTask(), { type: "openTaskDiff", request });
		expect(opened.route).toEqual({ ...taskRoute, diff: request });
		expect(opened.historyIndex).toBe(onTask().historyIndex + 1);

		// The regression this whole change exists for: Back used to leave the task.
		const back = reducer(opened, { type: "goBack" });
		expect(back.route).toEqual(taskRoute);

		expect(reducer(back, { type: "goForward" }).route).toEqual({ ...taskRoute, diff: request });
	});
});

// ---- A space is a subject of the board route, not a destination ----

describe("reducer — a board whose subject is a space", () => {
	const spaceRoute: Route = { screen: "project", projectId: "p1", spaceId: "sp_1" };
	const taskIn = (projectId: string, id: string): Task => ({ ...mockTask, id, projectId });

	function onSpaceBoard(tasks: Task[] = []): AppState {
		return { ...initialState, route: spaceRoute, routeHistory: [spaceRoute], currentProjectTasks: tasks };
	}

	it("keeps one fetch per member project instead of overwriting the board", () => {
		let state = onSpaceBoard();
		state = reducer(state, { type: "setTasks", projectId: "p1", tasks: [taskIn("p1", "a")] });
		state = reducer(state, { type: "setTasks", projectId: "p2", tasks: [taskIn("p2", "b")] });
		expect(state.currentProjectTasks.map((t) => t.id).sort()).toEqual(["a", "b"]);
	});

	it("a project board still refuses a fetch that belongs to another project", () => {
		const projectRoute: Route = { screen: "project", projectId: "p1" };
		const state: AppState = { ...initialState, route: projectRoute, routeHistory: [projectRoute] };
		expect(reducer(state, { type: "setTasks", projectId: "p2", tasks: [taskIn("p2", "b")] }).currentProjectTasks).toBe(state.currentProjectTasks);
	});
});

// ---- The space follows the user into a task, and back out again ----
//
// Threading spaceId through ~30 task-opening call sites would lose it at the one
// a future change forgets, so the reducer carries it. These cases ARE that
// guarantee: they must fail if the rule is removed.
describe("reducer — the space a task was opened through", () => {
	const spaceBoard: Route = { screen: "project", projectId: "p1", spaceId: "sp_1" };
	const onSpaceBoard: AppState = { ...initialState, route: spaceBoard, routeHistory: [spaceBoard] };

	function navigateFrom(state: AppState, route: Route): Route {
		return reducer(state, { type: "navigate", route }).route;
	}

	// A project switch (⌘1..9, the palette, a notification) is a destination, not
	// a task opened through the board: it must not drag the space along.
	it("a navigation flagged as a project switch inherits no space, split view included", () => {
		const route: Route = { screen: "project", projectId: "p9", taskView: true };
		expect(reducer(onSpaceBoard, { type: "navigate", route, inheritSpace: false }).route).toEqual(route);
		expect(reducer(onSpaceBoard, { type: "navigate", route, inheritSpace: true }).route)
			.toEqual({ ...route, spaceId: "sp_1" });
		expect(navigateFrom(onSpaceBoard, route)).toEqual({ ...route, spaceId: "sp_1" });
	});
});

// The navigation boundary Agent traffic's "Open task" goes through: an archived
// task has no terminal, so it must not land on the Active Tasks pane.
describe("taskOpenRoute", () => {
	it("sends an archived task to its project board with the detail request", () => {
		expect(taskOpenRoute("t1", "p1", "split", true)).toEqual({
			screen: "project",
			projectId: "p1",
			taskDetailId: "t1",
		});
		expect(taskOpenRoute("t1", "p1", "fullscreen", true)).toEqual({
			screen: "project",
			projectId: "p1",
			taskDetailId: "t1",
		});
	});
});

describe("reducer — per-project task snapshots", () => {
	const taskIn = (projectId: string, id: string, title = id): Task => ({ ...mockTask, id, projectId, title });
	const onBoard = (projectId: string, snapshots: AppState["taskSnapshots"] = {}): AppState => ({
		...initialState,
		route: { screen: "project", projectId },
		routeHistory: [{ screen: "project", projectId }],
		taskSnapshots: snapshots,
	});

	it("setTasks stores the snapshot even for a project that is not on screen", () => {
		const b = taskIn("p2", "b");
		const next = reducer(onBoard("p1"), { type: "setTasks", projectId: "p2", tasks: [b] });
		expect(next.taskSnapshots.p2).toEqual([b]);
		expect(next.currentProjectTasks).toEqual([]);
	});

	it("updateTask upserts into the snapshot of a board that is not on screen", () => {
		const b = taskIn("p2", "b");
		const state = onBoard("p1", { p2: [b, taskIn("p2", "c")] });
		const next = reducer(state, { type: "updateTask", task: { ...b, title: "renamed" } });
		expect(next.taskSnapshots.p2.map((t) => t.title)).toEqual(["renamed", "c"]);
	});

	it("a task that moved to another project leaves the old snapshot", () => {
		const state = onBoard("p1", { p1: [taskIn("p1", "t")], p2: [] });
		const next = reducer(state, { type: "updateTask", task: taskIn("p2", "t") });
		expect(next.taskSnapshots.p1).toEqual([]);
		expect(next.taskSnapshots.p2.map((t) => t.id)).toEqual(["t"]);
	});

	it("removeTask without a project id clears the task from every snapshot", () => {
		const state = onBoard("p1", { p1: [taskIn("p1", "t")], p2: [taskIn("p2", "t"), taskIn("p2", "u")] });
		const next = reducer(state, { type: "removeTask", taskId: "t" });
		expect(next.taskSnapshots.p1).toEqual([]);
		expect(next.taskSnapshots.p2.map((t) => t.id)).toEqual(["u"]);
	});
});
