import { reducer, initialState, routeTaskId, projectIdForRoute, routeSpaceId, routeAfterTaskClosed, taskOpenRoute, taskClosedHomeRoute, getTaskOpenMode, HISTORY_LIMIT, canGoBack, canGoForward, routeDiffRequest, routeWithDiff, routeWithoutDiff, routeShowsTaskWorkspace } from "../state";
import type { Route } from "../state";
import type { TaskInlineDiffRequest } from "../components/task-inline-diff";
import type { AppState, AppAction } from "../state";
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

describe("initialState", () => {
	it("has expected defaults", () => {
		expect(initialState).toEqual({
			route: { screen: "dashboard" },
			routeHistory: [{ screen: "dashboard" }],
			historyIndex: 0,
			projects: [],
			currentProjectTasks: [],
			taskSnapshots: {},
			loading: true,
			bellCounts: new Map(),
			bellReasons: new Map(),
			questionBells: new Map(),
			offerBells: new Map(),
			taskPorts: new Map(),
			taskDevServers: new Map(),
			taskResourceUsage: new Map(),
			taskMru: [],
		});
	});
});

describe("reducer", () => {
	it("navigate: updates route", () => {
		const next = reducer(initialState, {
			type: "navigate",
			route: { screen: "project", projectId: "p1" },
		});
		expect(next.route).toEqual({ screen: "project", projectId: "p1" });
	});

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

	it("navigate: caps history at HISTORY_LIMIT entries", () => {
		let state = initialState;
		for (let i = 0; i < HISTORY_LIMIT + 5; i++) {
			state = reducer(state, {
				type: "navigate",
				route: { screen: "project", projectId: `p${i}` },
			});
		}
		expect(state.routeHistory.length).toBe(HISTORY_LIMIT);
		expect(state.historyIndex).toBe(HISTORY_LIMIT - 1);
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

	it("navigate with replace: overwrites the current entry when the one before differs", () => {
		let state = reducer(initialState, { type: "navigate", route: { screen: "project-terminal", projectId: "p1" } });
		state = reducer(state, { type: "navigate", route: { screen: "project", projectId: "p1" }, replace: true });
		expect(state.routeHistory).toEqual([{ screen: "dashboard" }, { screen: "project", projectId: "p1" }]);
		state = reducer(state, { type: "goBack" });
		expect(state.route).toEqual({ screen: "dashboard" });
	});

	it("goBack: no-op when already at beginning", () => {
		const next = reducer(initialState, { type: "goBack" });
		expect(next).toBe(initialState);
	});

	it("goForward: moves to next route", () => {
		let state = reducer(initialState, {
			type: "navigate",
			route: { screen: "settings" },
		});
		state = reducer(state, { type: "goBack" });
		state = reducer(state, { type: "goForward" });
		expect(state.route).toEqual({ screen: "settings" });
		expect(state.historyIndex).toBe(1);
	});

	it("goForward: no-op when at end of history", () => {
		const state = reducer(initialState, {
			type: "navigate",
			route: { screen: "settings" },
		});
		const next = reducer(state, { type: "goForward" });
		expect(next).toBe(state);
	});

	it("goBack: clears bell for target route", () => {
		const bellCounts = new Map([["t1", 3]]);
		let state: AppState = { ...initialState, bellCounts };
		state = reducer(state, {
			type: "navigate",
			route: { screen: "task", projectId: "p1", taskId: "t1" },
		});
		state = reducer(state, {
			type: "navigate",
			route: { screen: "dashboard" },
		});
		// Bell was cleared on first navigate, re-add it
		state = { ...state, bellCounts: new Map([["t1", 2]]) };
		state = reducer(state, { type: "goBack" });
		expect(state.bellCounts.has("t1")).toBe(false);
	});

	it("canGoBack/canGoForward helpers", () => {
		expect(canGoBack(initialState)).toBe(false);
		expect(canGoForward(initialState)).toBe(false);

		let state = reducer(initialState, {
			type: "navigate",
			route: { screen: "settings" },
		});
		expect(canGoBack(state)).toBe(true);
		expect(canGoForward(state)).toBe(false);

		state = reducer(state, { type: "goBack" });
		expect(canGoBack(state)).toBe(false);
		expect(canGoForward(state)).toBe(true);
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

	it("navigate: clears bell when opening task in split view", () => {
		const bellCounts = new Map([["t1", 2]]);
		const state: AppState = {
			...initialState,
			bellCounts,
		};
		const next = reducer(state, {
			type: "navigate",
			route: { screen: "project", projectId: "p1", activeTaskId: "t1" },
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

	it("navigate: does not modify bellCounts when none exist", () => {
		const next = reducer(initialState, {
			type: "navigate",
			route: { screen: "task", projectId: "p1", taskId: "t1" },
		});
		expect(next.bellCounts.size).toBe(0);
		// bellCounts should be the same reference when unchanged
		expect(next.bellCounts).toBe(initialState.bellCounts);
	});

	it("navigate: does not clear bell when project route has no activeTaskId", () => {
		const bellCounts = new Map([["t1", 1]]);
		const state: AppState = {
			...initialState,
			bellCounts,
		};
		const next = reducer(state, {
			type: "navigate",
			route: { screen: "project", projectId: "p1" },
		});
		expect(next.bellCounts.get("t1")).toBe(1);
	});

	it("setProjects: replaces projects array", () => {
		const next = reducer(initialState, {
			type: "setProjects",
			projects: [mockProject],
		});
		expect(next.projects).toEqual([mockProject]);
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

	it("setTasks: replaces currentProjectTasks", () => {
		const state: AppState = {
			...initialState,
			route: { screen: "project", projectId: "p1" },
		};
		const next = reducer(state, {
			type: "setTasks",
			projectId: "p1",
			tasks: [mockTask],
		});
		expect(next.currentProjectTasks).toEqual([mockTask]);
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

	it("updateTask: leaves non-matching tasks unchanged", () => {
		const other: Task = { ...mockTask, id: "t2", title: "Other" };
		const state: AppState = {
			...initialState,
			currentProjectTasks: [mockTask, other],
		};
		const updated = { ...mockTask, title: "Updated" };
		const next = reducer(state, { type: "updateTask", task: updated });
		expect(next.currentProjectTasks[1]).toBe(other);
	});

	it("updateTask: adds new task when viewing the same project", () => {
		const newTask: Task = { ...mockTask, id: "t-new", title: "Created via CLI" };
		const state: AppState = {
			...initialState,
			route: { screen: "project", projectId: "p1" },
			currentProjectTasks: [mockTask],
		};
		const next = reducer(state, { type: "updateTask", task: newTask });
		expect(next.currentProjectTasks).toHaveLength(2);
		expect(next.currentProjectTasks[1].id).toBe("t-new");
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

	it("updateTask: ignores new task when on dashboard (no project context)", () => {
		const newTask: Task = { ...mockTask, id: "t-new" };
		const state: AppState = {
			...initialState,
			route: { screen: "dashboard" },
			currentProjectTasks: [],
		};
		const next = reducer(state, { type: "updateTask", task: newTask });
		expect(next.currentProjectTasks).toHaveLength(0);
	});

	it("updateTask: adds new task when on task screen for the same project", () => {
		const newTask: Task = { ...mockTask, id: "t-new", title: "CLI task" };
		const state: AppState = {
			...initialState,
			route: { screen: "task", projectId: "p1", taskId: "t1" },
			currentProjectTasks: [mockTask],
		};
		const next = reducer(state, { type: "updateTask", task: newTask });
		expect(next.currentProjectTasks).toHaveLength(2);
		expect(next.currentProjectTasks[1].id).toBe("t-new");
	});

	it("updateTask: adds new task when on project-settings screen for the same project", () => {
		const newTask: Task = { ...mockTask, id: "t-new", title: "CLI task" };
		const state: AppState = {
			...initialState,
			route: { screen: "project-settings", projectId: "p1" },
			currentProjectTasks: [mockTask],
		};
		const next = reducer(state, { type: "updateTask", task: newTask });
		expect(next.currentProjectTasks).toHaveLength(2);
		expect(next.currentProjectTasks[1].id).toBe("t-new");
	});

	it("updateTask: ignores new task when on settings screen (no project context)", () => {
		const newTask: Task = { ...mockTask, id: "t-new" };
		const state: AppState = {
			...initialState,
			route: { screen: "settings" },
			currentProjectTasks: [],
		};
		const next = reducer(state, { type: "updateTask", task: newTask });
		expect(next.currentProjectTasks).toHaveLength(0);
	});

	it("updateTask: ignores new task when on changelog screen (no project context)", () => {
		const newTask: Task = { ...mockTask, id: "t-new" };
		const state: AppState = {
			...initialState,
			route: { screen: "changelog" },
			currentProjectTasks: [],
		};
		const next = reducer(state, { type: "updateTask", task: newTask });
		expect(next.currentProjectTasks).toHaveLength(0);
	});

	it("updateTask: returns same state when task not found and no project context", () => {
		const newTask: Task = { ...mockTask, id: "t-new" };
		const state: AppState = {
			...initialState,
			route: { screen: "dashboard" },
			currentProjectTasks: [],
		};
		const next = reducer(state, { type: "updateTask", task: newTask });
		expect(next).toBe(state);
	});

	it("addTask: appends to currentProjectTasks", () => {
		const next = reducer(boardState, {
			type: "addTask",
			task: mockTask,
		});
		expect(next.currentProjectTasks).toEqual([mockTask]);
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

	it("addAttempts: drops attempts of a task belonging to another project", () => {
		const state: AppState = { ...boardState, currentProjectTasks: [mockTask] };
		const foreignSource: Task = { ...mockTask, id: "t-b", projectId: "p2", status: "in-progress" };
		const attempt: Task = { ...foreignSource, id: "a-b", groupId: "g1", variantIndex: 2 };
		const next = reducer(state, {
			type: "addAttempts",
			sourceTaskId: foreignSource.id,
			newAttempts: [attempt],
			updatedSource: { ...foreignSource, groupId: "g1", variantIndex: 1 },
		});
		expect(next).toBe(state);
	});

	it("removeTask: removes by id", () => {
		const state: AppState = {
			...initialState,
			currentProjectTasks: [mockTask],
		};
		const next = reducer(state, {
			type: "removeTask",
			taskId: "t1",
		});
		expect(next.currentProjectTasks).toEqual([]);
	});

	it("removeTask: scoped to the source project removes when that project is shown", () => {
		const state: AppState = {
			...initialState,
			route: { screen: "project", projectId: "p1" },
			currentProjectTasks: [mockTask],
		};
		const next = reducer(state, { type: "removeTask", taskId: "t1", projectId: "p1" });
		expect(next.currentProjectTasks).toEqual([]);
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

	it("addProject: appends to projects", () => {
		const next = reducer(initialState, {
			type: "addProject",
			project: mockProject,
		});
		expect(next.projects).toEqual([mockProject]);
	});

	it("addProject: replaces existing project with the same id", () => {
		const state: AppState = {
			...initialState,
			projects: [mockProject],
		};
		const updated = { ...mockProject, defaultBaseBranch: "develop" };

		const next = reducer(state, {
			type: "addProject",
			project: updated,
		});

		expect(next.projects).toEqual([updated]);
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

	it("removeProject: removes by id", () => {
		const state: AppState = {
			...initialState,
			projects: [mockProject],
		};
		const next = reducer(state, {
			type: "removeProject",
			projectId: "p1",
		});
		expect(next.projects).toEqual([]);
	});

	it("updateProject: updates matching project", () => {
		const state: AppState = {
			...initialState,
			projects: [mockProject],
		};
		const updated = { ...mockProject, name: "Renamed" };
		const next = reducer(state, {
			type: "updateProject",
			project: updated,
		});
		expect(next.projects[0].name).toBe("Renamed");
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

	it("spawnVariants: preserves other tasks", () => {
		const otherTask: Task = { ...mockTask, id: "t2", title: "Other" };
		const state: AppState = {
			...boardState,
			currentProjectTasks: [mockTask, otherTask],
		};
		const variant1: Task = {
			...mockTask,
			id: "v1",
			status: "in-progress",
			groupId: "g1",
			variantIndex: 1,
		};
		const next = reducer(state, {
			type: "spawnVariants",
			sourceTaskId: "t1",
			variants: [variant1],
		});
		expect(next.currentProjectTasks).toHaveLength(2);
		expect(next.currentProjectTasks.find((t) => t.id === "t2")).toBeDefined();
		expect(next.currentProjectTasks.find((t) => t.id === "v1")).toBeDefined();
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

	it("setLoading: updates loading flag", () => {
		const next = reducer(initialState, {
			type: "setLoading",
			loading: false,
		});
		expect(next.loading).toBe(false);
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

	it("updateTask: leaving User questions keeps the badge's other reasons", () => {
		let state = reducer(boardState, { type: "addBell", taskId: "t1", reason: "Need DB credentials" });
		state = reducer(state, { type: "addBell", taskId: "t1", reason: "Waiting for your answer", source: "question" });
		state = reducer(state, { type: "updateTask", task: { ...mockTask, id: "t1", status: "in-progress" } });
		expect(state.bellCounts.get("t1")).toBe(1);
		expect(state.bellReasons.get("t1")).toEqual(["Need DB credentials"]);
	});

	it("updateTask: a questions badge raised before its card could move outlasts updates of the unmoved card only", () => {
		const waiting = { ...mockTask, id: "t1", status: "in-progress" as const, movedAt: "2026-01-01T00:00:00.000Z" };
		const raised = reducer(boardState, { type: "addBell", taskId: "t1", reason: "Waiting for your answer", source: "question", beforeMoveOf: waiting.movedAt });
		const updated = reducer(raised, { type: "updateTask", task: waiting });
		expect(updated.bellCounts.get("t1")).toBe(1);

		const landed = reducer(updated, { type: "updateTask", task: { ...waiting, status: "user-questions", movedAt: "2026-01-02T00:00:00.000Z" } });
		expect(landed.bellCounts.get("t1")).toBe(1);
		const left = reducer(landed, { type: "updateTask", task: { ...waiting, movedAt: "2026-01-03T00:00:00.000Z" } });
		expect(left.bellCounts.has("t1")).toBe(false);
	});

	it("removeQuestionBell: takes the questions share only", () => {
		let state = reducer(boardState, { type: "addBell", taskId: "t1", reason: "Need DB credentials" });
		state = reducer(state, { type: "addBell", taskId: "t1", reason: "Waiting for your answer", source: "question", beforeMoveOf: null });
		state = reducer(state, { type: "removeQuestionBell", taskId: "t1" });
		expect(state.bellReasons.get("t1")).toEqual(["Need DB credentials"]);
		expect(reducer(state, { type: "removeQuestionBell", taskId: "t1" })).toBe(state);
	});

	it("clearBell: forgets the questions share, so a later badge is not undercounted", () => {
		let state = reducer(boardState, { type: "addBell", taskId: "t1", reason: "Waiting for your answer", source: "question" });
		state = reducer(state, { type: "clearBell", taskId: "t1" });
		state = reducer(state, { type: "addBell", taskId: "t1", reason: "Need DB credentials" });
		state = reducer(state, { type: "updateTask", task: { ...mockTask, id: "t1", status: "in-progress" } });
		expect(state.bellCounts.get("t1")).toBe(1);
	});

	// ---- addBell ----

	it("addBell: adds bell count for a task", () => {
		const next = reducer(initialState, { type: "addBell", taskId: "t1" });
		expect(next.bellCounts.get("t1")).toBe(1);
	});

	it("addBell: increments existing bell count", () => {
		const state: AppState = {
			...initialState,
			bellCounts: new Map([["t1", 2]]),
		};
		const next = reducer(state, { type: "addBell", taskId: "t1" });
		expect(next.bellCounts.get("t1")).toBe(3);
	});

	it("addBell: suppressed when viewing task terminal", () => {
		const state: AppState = {
			...initialState,
			route: { screen: "task", projectId: "p1", taskId: "t1" },
		};
		const next = reducer(state, { type: "addBell", taskId: "t1" });
		expect(next).toBe(state);
		expect(next.bellCounts.size).toBe(0);
	});

	it("addBell: suppressed when viewing task in split view", () => {
		const state: AppState = {
			...initialState,
			route: { screen: "project", projectId: "p1", activeTaskId: "t1" },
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

	it("addBell: not suppressed when project route has no activeTaskId", () => {
		const state: AppState = {
			...initialState,
			route: { screen: "project", projectId: "p1" },
		};
		const next = reducer(state, { type: "addBell", taskId: "t1" });
		expect(next.bellCounts.get("t1")).toBe(1);
	});

	// ---- clearBell ----

	it("clearBell: removes bell for a task", () => {
		const state: AppState = {
			...initialState,
			bellCounts: new Map([["t1", 5]]),
		};
		const next = reducer(state, { type: "clearBell", taskId: "t1" });
		expect(next.bellCounts.has("t1")).toBe(false);
	});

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

	it("removeBellReason: clears the task when it was the last bell", () => {
		const state: AppState = {
			...initialState,
			bellCounts: new Map([["t1", 1]]),
			bellReasons: new Map([["t1", ["Branch merged"]]]),
		};
		const next = reducer(state, { type: "removeBellReason", taskId: "t1", reason: "Branch merged" });
		expect(next.bellCounts.has("t1")).toBe(false);
		expect(next.bellReasons.has("t1")).toBe(false);
	});

	it("removeBellReason: no-op when that reason is not ringing", () => {
		const state: AppState = {
			...initialState,
			bellCounts: new Map([["t1", 3]]),
			bellReasons: new Map([["t1", ["Agent needs input"]]]),
		};
		expect(reducer(state, { type: "removeBellReason", taskId: "t1", reason: "Branch merged" })).toBe(state);
	});

	it("clearBell: no-op when task has no bell", () => {
		const next = reducer(initialState, { type: "clearBell", taskId: "t1" });
		expect(next).toBe(initialState);
	});

	it("clearBell: preserves other bells", () => {
		const state: AppState = {
			...initialState,
			bellCounts: new Map([["t1", 2], ["t2", 3]]),
		};
		const next = reducer(state, { type: "clearBell", taskId: "t1" });
		expect(next.bellCounts.has("t1")).toBe(false);
		expect(next.bellCounts.get("t2")).toBe(3);
	});

	// ---- addBell with reason (dev3 attention) ----

	it("addBell: stores reason as a list and bumps count", () => {
		const next = reducer(initialState, { type: "addBell", taskId: "t1", reason: "PR is ready" });
		expect(next.bellCounts.get("t1")).toBe(1);
		expect(next.bellReasons.get("t1")).toEqual(["PR is ready"]);
	});

	it("addBell: accumulates multiple reasons in order", () => {
		let state = reducer(initialState, { type: "addBell", taskId: "t1", reason: "one" });
		state = reducer(state, { type: "addBell", taskId: "t1", reason: "two" });
		state = reducer(state, { type: "addBell", taskId: "t1", reason: "three" });
		expect(state.bellCounts.get("t1")).toBe(3);
		expect(state.bellReasons.get("t1")).toEqual(["one", "two", "three"]);
	});

	it("addBell: caps reasons at 5, dropping the oldest", () => {
		let state: AppState = initialState;
		for (const r of ["r1", "r2", "r3", "r4", "r5", "r6", "r7"]) {
			state = reducer(state, { type: "addBell", taskId: "t1", reason: r });
		}
		expect(state.bellCounts.get("t1")).toBe(7);
		expect(state.bellReasons.get("t1")).toEqual(["r3", "r4", "r5", "r6", "r7"]);
	});

	it("addBell: forced attention bypasses suppression for the focused task", () => {
		const state: AppState = {
			...initialState,
			route: { screen: "task", projectId: "p1", taskId: "t1" },
		};
		const next = reducer(state, { type: "addBell", taskId: "t1", reason: "Overflow", force: true });
		expect(next.bellCounts.get("t1")).toBe(1);
		expect(next.bellReasons.get("t1")).toEqual(["Overflow"]);
	});

	it("addBell: forced attention counts every event and moves duplicate reasons to newest", () => {
		let state = initialState;
		for (const reason of ["one", "two", "three", "four", "five", "three", "six"]) {
			state = reducer(state, { type: "addBell", taskId: "t1", reason, force: true });
		}
		expect(state.bellCounts.get("t1")).toBe(7);
		expect(state.bellReasons.get("t1")).toEqual(["two", "four", "five", "three", "six"]);
	});

	it("addBell: without reason leaves bellReasons untouched", () => {
		const next = reducer(initialState, { type: "addBell", taskId: "t1" });
		expect(next.bellCounts.get("t1")).toBe(1);
		expect(next.bellReasons).toBe(initialState.bellReasons);
		expect(next.bellReasons.size).toBe(0);
	});

	it("addBell: empty/whitespace reason bumps count but adds no list entry", () => {
		const next = reducer(initialState, { type: "addBell", taskId: "t1", reason: "   " });
		expect(next.bellCounts.get("t1")).toBe(1);
		expect(next.bellReasons.has("t1")).toBe(false);
	});

	it("clearBell: clears reasons alongside the count", () => {
		const state: AppState = {
			...initialState,
			bellCounts: new Map([["t1", 1]]),
			bellReasons: new Map([["t1", ["needs input"]]]),
		};
		const next = reducer(state, { type: "clearBell", taskId: "t1" });
		expect(next.bellCounts.has("t1")).toBe(false);
		expect(next.bellReasons.has("t1")).toBe(false);
	});

	it("clearBell: clears a reason-only badge even with no count", () => {
		const state: AppState = {
			...initialState,
			bellReasons: new Map([["t1", ["ping"]]]),
		};
		const next = reducer(state, { type: "clearBell", taskId: "t1" });
		expect(next.bellReasons.has("t1")).toBe(false);
	});

	it("navigate: clears the focused task's reasons along with its bell", () => {
		const state: AppState = {
			...initialState,
			bellCounts: new Map([["t1", 2]]),
			bellReasons: new Map([["t1", ["look here", "and here"]]]),
		};
		const next = reducer(state, { type: "navigate", route: { screen: "task", projectId: "p1", taskId: "t1" } });
		expect(next.bellCounts.has("t1")).toBe(false);
		expect(next.bellReasons.has("t1")).toBe(false);
	});

	// ---- setPorts ----

	it("setPorts: adds ports for a task", () => {
		const ports = [{ port: 3000, pid: 123, processName: "node" }];
		const next = reducer(initialState, { type: "setPorts", taskId: "t1", ports });
		expect(next.taskPorts.get("t1")).toEqual(ports);
	});

	it("setPorts: updates existing ports", () => {
		const state: AppState = {
			...initialState,
			taskPorts: new Map([["t1", [{ port: 3000, pid: 123, processName: "node" }]]]),
		};
		const newPorts = [{ port: 8080, pid: 456, processName: "bun" }];
		const next = reducer(state, { type: "setPorts", taskId: "t1", ports: newPorts });
		expect(next.taskPorts.get("t1")).toEqual(newPorts);
	});

	it("setPorts: removes entry when ports is empty", () => {
		const state: AppState = {
			...initialState,
			taskPorts: new Map([["t1", [{ port: 3000, pid: 123, processName: "node" }]]]),
		};
		const next = reducer(state, { type: "setPorts", taskId: "t1", ports: [] });
		expect(next.taskPorts.has("t1")).toBe(false);
	});

	// ---- clearPorts ----

	it("clearPorts: removes ports for a task", () => {
		const state: AppState = {
			...initialState,
			taskPorts: new Map([["t1", [{ port: 3000, pid: 123, processName: "node" }]]]),
		};
		const next = reducer(state, { type: "clearPorts", taskId: "t1" });
		expect(next.taskPorts.has("t1")).toBe(false);
	});

	it("clearPorts: no-op when task has no ports", () => {
		const next = reducer(initialState, { type: "clearPorts", taskId: "t1" });
		expect(next).toBe(initialState);
	});

	// ---- setResourceUsage ----

	it("setResourceUsage: adds usage for a task", () => {
		const usage = { cpu: 42.5, rss: 1024 * 1024 * 512 };
		const next = reducer(initialState, { type: "setResourceUsage", taskId: "t1", usage });
		expect(next.taskResourceUsage.get("t1")).toEqual(usage);
	});

	it("setResourceUsage: updates existing usage", () => {
		const state: AppState = {
			...initialState,
			taskResourceUsage: new Map([["t1", { cpu: 10, rss: 1024 }]]),
		};
		const usage = { cpu: 50, rss: 2048 };
		const next = reducer(state, { type: "setResourceUsage", taskId: "t1", usage });
		expect(next.taskResourceUsage.get("t1")).toEqual(usage);
	});

	// ---- clearResourceUsage ----

	it("clearResourceUsage: removes usage for a task", () => {
		const state: AppState = {
			...initialState,
			taskResourceUsage: new Map([["t1", { cpu: 10, rss: 1024 }]]),
		};
		const next = reducer(state, { type: "clearResourceUsage", taskId: "t1" });
		expect(next.taskResourceUsage.has("t1")).toBe(false);
	});

	it("clearResourceUsage: no-op when task has no usage", () => {
		const next = reducer(initialState, { type: "clearResourceUsage", taskId: "t1" });
		expect(next).toBe(initialState);
	});

	it("unknown action: returns state unchanged", () => {
		const next = reducer(initialState, {
			type: "unknownAction" as AppAction["type"],
		} as AppAction);
		expect(next).toBe(initialState);
	});
});

describe("routeTaskId", () => {
	it("returns taskId for a full-page task route", () => {
		expect(routeTaskId({ screen: "task", projectId: "p1", taskId: "t9" })).toBe("t9");
	});

	it("returns activeTaskId for a split project route", () => {
		expect(routeTaskId({ screen: "project", projectId: "p1", activeTaskId: "t5" })).toBe("t5");
	});

	it("returns null for a project route with no active task", () => {
		expect(routeTaskId({ screen: "project", projectId: "p1" })).toBeNull();
		expect(routeTaskId({ screen: "dashboard" })).toBeNull();
	});
});

describe("routeAfterTaskClosed", () => {
	it("fullscreen open-mode: a full-page task view returns to the Kanban board (no split task list)", () => {
		expect(routeAfterTaskClosed({ screen: "task", projectId: "p1", taskId: "t9" }, "t9", "fullscreen")).toEqual({
			screen: "project",
			projectId: "p1",
		});
	});

	it("split open-mode: deselects the task in a split task view", () => {
		expect(
			routeAfterTaskClosed({ screen: "project", projectId: "p1", taskView: true, activeTaskId: "t5" }, "t5", "split"),
		).toEqual({ screen: "project", projectId: "p1", taskView: true });
	});

	it("split open-mode: a zoomed (full-page) task returns to the split task view, not the board", () => {
		// A split-mode user can temporarily "zoom" a task to full-page (screen: "task").
		// On completion they must land back in their split view, not the bare board.
		expect(routeAfterTaskClosed({ screen: "task", projectId: "p1", taskId: "t9" }, "t9", "split")).toEqual({
			screen: "project",
			projectId: "p1",
			taskView: true,
		});
	});

	it("returns null on the bare Kanban board (no navigation), regardless of open-mode", () => {
		expect(routeAfterTaskClosed({ screen: "project", projectId: "p1" }, "t9", "split")).toBeNull();
		expect(routeAfterTaskClosed({ screen: "project", projectId: "p1" }, "t9", "fullscreen")).toBeNull();
	});

	it("returns null when viewing a different task", () => {
		expect(routeAfterTaskClosed({ screen: "task", projectId: "p1", taskId: "other" }, "t9", "fullscreen")).toBeNull();
		expect(
			routeAfterTaskClosed({ screen: "project", projectId: "p1", activeTaskId: "other" }, "t9", "split"),
		).toBeNull();
	});

	it("returns null for non-project screens", () => {
		expect(routeAfterTaskClosed({ screen: "dashboard" }, "t9", "split")).toBeNull();
		expect(routeAfterTaskClosed({ screen: "dashboard" }, "t9", "fullscreen")).toBeNull();
	});
});

describe("taskClosedHomeRoute", () => {
	it("fullscreen open-mode: the Kanban board", () => {
		expect(taskClosedHomeRoute("p1", "fullscreen")).toEqual({ screen: "project", projectId: "p1" });
	});

	it("split open-mode: the split task view with no task selected", () => {
		expect(taskClosedHomeRoute("p1", "split")).toEqual({ screen: "project", projectId: "p1", taskView: true });
	});
});

describe("getTaskOpenMode", () => {
	afterEach(() => {
		localStorage.removeItem("dev3-task-open-mode");
	});

	it("returns fullscreen when the preference is set", () => {
		localStorage.setItem("dev3-task-open-mode", "fullscreen");
		expect(getTaskOpenMode()).toBe("fullscreen");
	});

	it("defaults to split when unset or unrecognized", () => {
		expect(getTaskOpenMode()).toBe("split");
		localStorage.setItem("dev3-task-open-mode", "banana");
		expect(getTaskOpenMode()).toBe("split");
	});
});

describe("projectIdForRoute", () => {
	it("returns the projectId for every project-bearing screen", () => {
		expect(projectIdForRoute({ screen: "project", projectId: "p1" })).toBe("p1");
		expect(projectIdForRoute({ screen: "project", projectId: "p1", taskView: true })).toBe("p1");
		expect(projectIdForRoute({ screen: "project", projectId: "p1", activeTaskId: "t1" })).toBe("p1");
		expect(projectIdForRoute({ screen: "project-terminal", projectId: "p2" })).toBe("p2");
		expect(projectIdForRoute({ screen: "task", projectId: "p3", taskId: "t9" })).toBe("p3");
		expect(projectIdForRoute({ screen: "project-settings", projectId: "p4" })).toBe("p4");
	});

	it("returns null for project-less screens", () => {
		expect(projectIdForRoute({ screen: "dashboard" })).toBeNull();
		expect(projectIdForRoute({ screen: "changelog" })).toBeNull();
	});
});

describe("taskMru tracking", () => {
	it("navigate to a task pushes it to the front of the MRU", () => {
		const next = reducer(initialState, {
			type: "navigate",
			route: { screen: "task", projectId: "p1", taskId: "a" },
		});
		expect(next.taskMru).toEqual(["a"]);
	});

	it("navigate to a non-task route leaves MRU untouched", () => {
		const next = reducer(initialState, {
			type: "navigate",
			route: { screen: "dashboard" },
		});
		expect(next.taskMru).toEqual([]);
	});

	it("revisiting a task moves it to the front without duplicating", () => {
		let s: AppState = initialState;
		s = reducer(s, { type: "navigate", route: { screen: "task", projectId: "p1", taskId: "a" } });
		s = reducer(s, { type: "navigate", route: { screen: "task", projectId: "p1", taskId: "b" } });
		s = reducer(s, { type: "navigate", route: { screen: "project", projectId: "p1", activeTaskId: "a" } });
		expect(s.taskMru).toEqual(["a", "b"]);
	});

	it("goBack/goForward also bump the MRU for the task they land on", () => {
		let s: AppState = initialState;
		s = reducer(s, { type: "navigate", route: { screen: "task", projectId: "p1", taskId: "a" } });
		s = reducer(s, { type: "navigate", route: { screen: "task", projectId: "p1", taskId: "b" } });
		s = reducer(s, { type: "goBack" }); // back to a
		expect(s.taskMru[0]).toBe("a");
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

	it("closeTaskDiff steps back rather than pushing, keeping Forward alive", () => {
		const closed = reducer(reducer(onTask(), { type: "openTaskDiff", request }), { type: "closeTaskDiff" });
		expect(closed.route).toEqual(taskRoute);
		expect(closed.historyIndex).toBe(onTask().historyIndex);
		expect(reducer(closed, { type: "goForward" }).route).toEqual({ ...taskRoute, diff: request });
	});

	it("re-opening from inside the diff retargets the same step instead of stacking", () => {
		const opened = reducer(onTask(), { type: "openTaskDiff", request });
		const retargeted = reducer(opened, {
			type: "openTaskDiff",
			request: { mode: "uncommitted", focusFile: "src/a.ts" },
		});
		expect(retargeted.historyIndex).toBe(opened.historyIndex);
		expect(retargeted.routeHistory).toHaveLength(opened.routeHistory.length);
		// One Back, not two, still lands on the task.
		expect(reducer(retargeted, { type: "goBack" }).route).toEqual(taskRoute);
	});

	it("closing a diff reached without its task underneath drops the diff in place", () => {
		// Deep link straight into the diff (notification / PR comment link).
		const deepLinked = reducer(initialState, { type: "navigate", route: { ...taskRoute, diff: request } });
		const closed = reducer(deepLinked, { type: "closeTaskDiff" });
		expect(closed.route).toEqual(taskRoute);
		expect(closed.historyIndex).toBe(deepLinked.historyIndex);
	});

	it("ignores a diff opened on a route that has no task in view", () => {
		const onBoard = reducer(initialState, { type: "navigate", route: board });
		expect(reducer(onBoard, { type: "openTaskDiff", request })).toBe(onBoard);
	});

	it("routeWithDiff / routeWithoutDiff / routeDiffRequest agree", () => {
		const withDiff = routeWithDiff(taskRoute, request);
		expect(withDiff && routeDiffRequest(withDiff)).toEqual(request);
		expect(withDiff && routeWithoutDiff(withDiff)).toEqual(taskRoute);
		expect(routeDiffRequest(board)).toBeNull();
		// A project route with no active task cannot hold a diff.
		expect(routeWithDiff(board, request)).toBeNull();
	});

	// The artifact dock lives in the workspace pane, which the diff replaces.
	it("routeShowsTaskWorkspace is false while the diff covers the task", () => {
		const taskId = routeTaskId(taskRoute)!;
		expect(routeShowsTaskWorkspace(taskRoute, taskId)).toBe(true);
		expect(routeShowsTaskWorkspace(routeWithDiff(taskRoute, request)!, taskId)).toBe(false);
		expect(routeShowsTaskWorkspace(taskRoute, "another-task")).toBe(false);
		expect(routeShowsTaskWorkspace(board, taskId)).toBe(false);
	});
});


// ---- A space is a subject of the board route, not a destination ----

describe("routeSpaceId", () => {
	it("is null on every route that is not a board about a space", () => {
		expect(routeSpaceId({ screen: "dashboard" })).toBeNull();
		expect(routeSpaceId({ screen: "project", projectId: "p1" })).toBeNull();
		expect(routeSpaceId({ screen: "task", projectId: "p1", taskId: "t1" })).toBeNull();
	});

	it("is the space when the board carries one", () => {
		expect(routeSpaceId({ screen: "project", projectId: "p1", spaceId: "sp_1" })).toBe("sp_1");
	});

	// A task route carries one too, so a task opened out of a space board is still
	// scoped to that space — which of a project's several spaces the user came
	// through is not derivable from the project.
	it("is the space when a full-page task route carries one", () => {
		expect(routeSpaceId({ screen: "task", projectId: "p1", spaceId: "sp_1", taskId: "t1" })).toBe("sp_1");
	});

	// The whole reason a space rides on the board route rather than becoming its
	// own screen: nothing that reads a project out of the route starts seeing null.
	it("a space board still resolves to a project", () => {
		expect(projectIdForRoute({ screen: "project", projectId: "p1", spaceId: "sp_1" })).toBe("p1");
	});
});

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

	it("a re-fetch replaces only that project's slice", () => {
		let state = onSpaceBoard([taskIn("p1", "a"), taskIn("p2", "b")]);
		state = reducer(state, { type: "setTasks", projectId: "p2", tasks: [taskIn("p2", "c")] });
		expect(state.currentProjectTasks.map((t) => t.id).sort()).toEqual(["a", "c"]);
	});

	it("keeps a card pushed for a member project that is not the anchor", () => {
		const state = reducer(onSpaceBoard(), { type: "updateTask", task: taskIn("p2", "b") });
		expect(state.currentProjectTasks.map((t) => t.id)).toEqual(["b"]);
	});

	it("zooming out from a project to its space empties the cached list, so it refetches", () => {
		const projectRoute: Route = { screen: "project", projectId: "p1" };
		const state: AppState = { ...initialState, route: projectRoute, routeHistory: [projectRoute], currentProjectTasks: [taskIn("p1", "a")] };
		const next = reducer(state, { type: "navigate", route: spaceRoute });
		expect(next.currentProjectTasks).toEqual([]);
	});

	it("a project board still refuses a fetch that belongs to another project", () => {
		const projectRoute: Route = { screen: "project", projectId: "p1" };
		const state: AppState = { ...initialState, route: projectRoute, routeHistory: [projectRoute] };
		expect(reducer(state, { type: "setTasks", projectId: "p2", tasks: [taskIn("p2", "b")] }).currentProjectTasks).toBe(state.currentProjectTasks);
	});

	// A full-page task route carries a space for scope and breadcrumb purposes but
	// renders no board, so the multi-project store branches must ignore it.
	it("a full-page task route carrying a space is not treated as a space board", () => {
		const taskRoute: Route = { screen: "task", projectId: "p1", spaceId: "sp_1", taskId: "t1" };
		const state: AppState = { ...initialState, route: taskRoute, routeHistory: [taskRoute] };
		expect(reducer(state, { type: "setTasks", projectId: "p2", tasks: [taskIn("p2", "b")] }).currentProjectTasks).toBe(state.currentProjectTasks);
		expect(reducer(state, { type: "updateTask", task: taskIn("p2", "b") })).toBe(state);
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

	it("a full-page task opened with no space named inherits the board's", () => {
		expect(navigateFrom(onSpaceBoard, { screen: "task", projectId: "p1", taskId: "t1" }))
			.toEqual({ screen: "task", projectId: "p1", spaceId: "sp_1", taskId: "t1" });
	});

	it("a split-view task inherits it too", () => {
		expect(navigateFrom(onSpaceBoard, { screen: "project", projectId: "p1", activeTaskId: "t1" }))
			.toEqual({ screen: "project", projectId: "p1", spaceId: "sp_1", activeTaskId: "t1" });
	});

	// A member project's task opened from the space board keeps the space even
	// though the route's project changes — that is the point of a space board.
	it("carries across to another member project's task", () => {
		expect(navigateFrom(onSpaceBoard, { screen: "project", projectId: "p2", activeTaskId: "t9" }))
			.toEqual({ screen: "project", projectId: "p2", spaceId: "sp_1", activeTaskId: "t9" });
	});

	it("the empty split view (task closed) keeps the space", () => {
		expect(navigateFrom(onSpaceBoard, { screen: "project", projectId: "p1", taskView: true }))
			.toEqual({ screen: "project", projectId: "p1", spaceId: "sp_1", taskView: true });
	});

	// The project switcher navigates to a bare board: there the click means "this
	// project's own board", never "the space I happened to be in".
	it("a bare board route is left alone", () => {
		expect(navigateFrom(onSpaceBoard, { screen: "project", projectId: "p2" }))
			.toEqual({ screen: "project", projectId: "p2" });
	});

	// A project switch (⌘1..9, the palette, a notification) is a destination, not
	// a task opened through the board: it must not drag the space along.
	it("a navigation flagged as a project switch inherits no space, split view included", () => {
		const route: Route = { screen: "project", projectId: "p9", taskView: true };
		expect(reducer(onSpaceBoard, { type: "navigate", route, inheritSpace: false }).route).toEqual(route);
		expect(reducer(onSpaceBoard, { type: "navigate", route, inheritSpace: true }).route)
			.toEqual({ ...route, spaceId: "sp_1" });
		expect(navigateFrom(onSpaceBoard, route)).toEqual({ ...route, spaceId: "sp_1" });
	});

	it("an explicitly named space wins over the one being left", () => {
		expect(navigateFrom(onSpaceBoard, { screen: "task", projectId: "p1", spaceId: "sp_2", taskId: "t1" }))
			.toEqual({ screen: "task", projectId: "p1", spaceId: "sp_2", taskId: "t1" });
	});

	it("invents no space when there was none to carry", () => {
		const projectBoard: Route = { screen: "project", projectId: "p1" };
		const state: AppState = { ...initialState, route: projectBoard, routeHistory: [projectBoard] };
		expect(navigateFrom(state, { screen: "task", projectId: "p1", taskId: "t1" }))
			.toEqual({ screen: "task", projectId: "p1", taskId: "t1" });
	});

	it("a task opened from a space keeps it through Back and Forward", () => {
		let state = reducer(onSpaceBoard, { type: "navigate", route: { screen: "task", projectId: "p1", taskId: "t1" } });
		state = reducer(state, { type: "navigate", route: { screen: "dashboard" } });
		state = reducer(state, { type: "goBack" });
		expect(state.route).toEqual({ screen: "task", projectId: "p1", spaceId: "sp_1", taskId: "t1" });
		state = reducer(state, { type: "goBack" });
		expect(state.route).toEqual(spaceBoard);
		state = reducer(state, { type: "goForward" });
		expect(state.route).toEqual({ screen: "task", projectId: "p1", spaceId: "sp_1", taskId: "t1" });
	});

	// Stepping must replay what was stored: a stored spaceless route stays
	// spaceless, or the stack stops describing where the user actually went.
	it("Back does not re-run inheritance over a stored route", () => {
		const bareBoard: Route = { screen: "project", projectId: "p2" };
		const taskRoute: Route = { screen: "task", projectId: "p2", taskId: "t2" };
		const state: AppState = {
			...initialState,
			route: spaceBoard,
			routeHistory: [bareBoard, taskRoute, spaceBoard],
			historyIndex: 2,
		};
		expect(reducer(state, { type: "goBack" }).route).toEqual(taskRoute);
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

	it("keeps an active task on its workspace in either open mode", () => {
		expect(taskOpenRoute("t1", "p1", "split", false)).toEqual({
			screen: "project",
			projectId: "p1",
			activeTaskId: "t1",
		});
		expect(taskOpenRoute("t1", "p1", "fullscreen", false)).toEqual({
			screen: "task",
			projectId: "p1",
			taskId: "t1",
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

	it("navigating to another board keeps every snapshot", () => {
		const a = taskIn("p1", "a");
		const state: AppState = { ...onBoard("p1", { p1: [a] }), currentProjectTasks: [a] };
		const next = reducer(state, { type: "navigate", route: { screen: "project", projectId: "p2" } });
		expect(next.taskSnapshots).toEqual({ p1: [a] });
	});

	it("switching to a board without a snapshot still clears the current tasks", () => {
		const a = taskIn("p1", "a");
		const state: AppState = { ...onBoard("p1", { p1: [a] }), currentProjectTasks: [a] };
		const next = reducer(state, { type: "navigate", route: { screen: "project", projectId: "p2" } });
		expect(next.currentProjectTasks).toEqual([]);
		expect(next.taskSnapshots.p2).toBeUndefined();
	});

	it("updateTask upserts into the snapshot of a board that is not on screen", () => {
		const b = taskIn("p2", "b");
		const state = onBoard("p1", { p2: [b, taskIn("p2", "c")] });
		const next = reducer(state, { type: "updateTask", task: { ...b, title: "renamed" } });
		expect(next.taskSnapshots.p2.map((t) => t.title)).toEqual(["renamed", "c"]);
	});

	it("updateTask appends a new task to an existing snapshot", () => {
		const next = reducer(onBoard("p1", { p2: [] }), { type: "updateTask", task: taskIn("p2", "b") });
		expect(next.taskSnapshots.p2.map((t) => t.id)).toEqual(["b"]);
	});

	it("updateTask does not create a snapshot for a project that has none", () => {
		const next = reducer(onBoard("p1"), { type: "updateTask", task: taskIn("p2", "b") });
		expect(next.taskSnapshots).toEqual({});
	});

	it("a task that moved to another project leaves the old snapshot", () => {
		const state = onBoard("p1", { p1: [taskIn("p1", "t")], p2: [] });
		const next = reducer(state, { type: "updateTask", task: taskIn("p2", "t") });
		expect(next.taskSnapshots.p1).toEqual([]);
		expect(next.taskSnapshots.p2.map((t) => t.id)).toEqual(["t"]);
	});

	it("removeTask with a project id touches only that snapshot", () => {
		const state = onBoard("p1", { p1: [taskIn("p1", "t")], p2: [taskIn("p2", "t")] });
		const next = reducer(state, { type: "removeTask", taskId: "t", projectId: "p2" });
		expect(next.taskSnapshots.p2).toEqual([]);
		expect(next.taskSnapshots.p1).toBe(state.taskSnapshots.p1);
	});

	it("removeTask without a project id clears the task from every snapshot", () => {
		const state = onBoard("p1", { p1: [taskIn("p1", "t")], p2: [taskIn("p2", "t"), taskIn("p2", "u")] });
		const next = reducer(state, { type: "removeTask", taskId: "t" });
		expect(next.taskSnapshots.p1).toEqual([]);
		expect(next.taskSnapshots.p2.map((t) => t.id)).toEqual(["u"]);
	});

	it("addTask upserts into an existing snapshot only", () => {
		const state = onBoard("p1", { p2: [] });
		expect(reducer(state, { type: "addTask", task: taskIn("p2", "b") }).taskSnapshots.p2).toHaveLength(1);
		expect(reducer(state, { type: "addTask", task: taskIn("p3", "c") }).taskSnapshots.p3).toBeUndefined();
	});

	it("spawnVariants replaces the source task with its variants in the snapshot", () => {
		const state = onBoard("p1", { p2: [taskIn("p2", "src")] });
		const next = reducer(state, { type: "spawnVariants", sourceTaskId: "src", variants: [taskIn("p2", "v1"), taskIn("p2", "v2")] });
		expect(next.taskSnapshots.p2.map((t) => t.id)).toEqual(["v1", "v2"]);
	});

	it("addAttempts updates the source and appends the attempts in the snapshot", () => {
		const state = onBoard("p1", { p2: [taskIn("p2", "src")] });
		const next = reducer(state, { type: "addAttempts", sourceTaskId: "src", newAttempts: [taskIn("p2", "a1")], updatedSource: taskIn("p2", "src", "updated") });
		expect(next.taskSnapshots.p2.map((t) => t.title)).toEqual(["updated", "a1"]);
	});

	it("addAttempts never adds the source to a snapshot that lacks it, and re-appends existing attempts", () => {
		const state = onBoard("p1", { p2: [taskIn("p2", "a1", "old"), taskIn("p2", "other")] });
		const next = reducer(state, { type: "addAttempts", sourceTaskId: "src", newAttempts: [taskIn("p2", "a1", "new")], updatedSource: taskIn("p2", "src", "updated") });
		expect(next.taskSnapshots.p2.map((t) => `${t.id}:${t.title}`)).toEqual(["other:other", "a1:new"]);
	});

	it("updateTask and addTask with the identical task object keep the same state", () => {
		const b = taskIn("p2", "b");
		const state = onBoard("p1", { p2: [b] });
		expect(reducer(state, { type: "updateTask", task: b })).toBe(state);
		expect(reducer(state, { type: "addTask", task: b })).toBe(state);
	});

	it("removeProject drops that project's snapshot", () => {
		const state = onBoard("p1", { p1: [taskIn("p1", "a")], p2: [taskIn("p2", "b")] });
		const next = reducer(state, { type: "removeProject", projectId: "p2" });
		expect(Object.keys(next.taskSnapshots)).toEqual(["p1"]);
	});

	it("an action that changes no snapshot keeps the snapshots object", () => {
		const state = onBoard("p1", { p2: [taskIn("p2", "b")] });
		expect(reducer(state, { type: "removeTask", taskId: "missing" }).taskSnapshots).toBe(state.taskSnapshots);
	});
});
