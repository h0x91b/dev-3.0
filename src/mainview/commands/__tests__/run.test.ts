import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { BUILTIN_COMMANDS_PLUGIN } from "../builtins";
import { getCommandsRegistry } from "../registry";
import { applyBuiltinPlugins } from "../../plugins/runtime";
import type { AppActionContext } from "../../app-actions";
import type { AppState } from "../../state";

const { request, moveTaskToStatus } = vi.hoisted(() => ({
	request: {
		setTmuxTheme: vi.fn(() => Promise.resolve()),
		pullProjectMain: vi.fn(() => Promise.resolve()),
		createPullRequest: vi.fn(() => Promise.resolve()),
		runDevServer: vi.fn(() => Promise.resolve()),
		stopDevServer: vi.fn(() => Promise.resolve()),
		getDevServerStatus: vi.fn(() => Promise.resolve({ running: true })),
		toggleTaskWatch: vi.fn(() => Promise.resolve()),
		openFolder: vi.fn(() => Promise.resolve()),
	},
	moveTaskToStatus: vi.fn((_opts: unknown) => Promise.resolve(true)),
}));
vi.mock("../../rpc", () => ({ api: { request } }));
vi.mock("../../utils/moveTaskToStatus", () => ({ moveTaskToStatus }));

const TASK = { id: "t1", projectId: "p1", worktreePath: "/wt/t1", watched: false };
const PROJECT = { id: "p1", kind: "git" };

function taskCtx(): AppActionContext {
	return {
		state: {
			route: { screen: "task", projectId: "p1", taskId: "t1" },
			projects: [PROJECT],
			currentProjectTasks: [TASK],
		} as unknown as AppState,
		dispatch: vi.fn(),
		setLocale: vi.fn(),
		t: ((key: string) => key) as never,
	};
}

type Effect =
	| { dispatch: unknown }
	| { rpc: keyof typeof request; args: unknown[] }
	| { move: string; alwaysConfirm?: boolean }
	| { check: () => void };

const nav = (route: unknown): Effect => ({ dispatch: { type: "navigate", route } });
const target = { taskId: "t1", projectId: "p1" };

/** What each palette command did when it was a menuRouter action, run on a task screen. */
const EXPECTED: Record<string, Effect[]> = {
	"view-board": [nav({ screen: "project", projectId: "p1" })],
	"toggle-streamer-mode": [{ check: () => expect(localStorage.getItem("dev3-streamer-mode")).toBe("on") }],
	"project-create-pr": [{ rpc: "createPullRequest", args: [target] }],
	"project-dev-server-restart": [
		{ rpc: "stopDevServer", args: [target] },
		{ rpc: "runDevServer", args: [{ ...target, focus: true }] },
	],
	"task-open-in-finder": [{ rpc: "openFolder", args: [{ path: "/wt/t1" }] }],
	"task-move-review-user": [{ move: "review-by-user" }],
};

describe("built-in palette commands", () => {
	beforeAll(() => {
		applyBuiltinPlugins([], [BUILTIN_COMMANDS_PLUGIN]);
	});
	afterEach(() => {
		vi.clearAllMocks();
		localStorage.clear();
		delete document.documentElement.dataset.streamer;
	});

	it.each(Object.entries(EXPECTED))("%s runs as it did through the menu router", async (name, effects) => {
		const command = getCommandsRegistry().get(`builtin:${name}`)?.def;
		expect(command).toBeDefined();
		const ctx = taskCtx();
		if (command!.origin !== "builtin") throw new Error("not a built-in");
		await command!.run(ctx);
		for (const effect of effects) {
			if ("dispatch" in effect) {
				expect(ctx.dispatch).toHaveBeenCalledWith(effect.dispatch);
			} else if ("rpc" in effect) {
				expect(request[effect.rpc]).toHaveBeenCalledWith(...effect.args);
			} else if ("move" in effect) {
				expect(moveTaskToStatus).toHaveBeenCalledWith(expect.objectContaining({ task: TASK, project: PROJECT, newStatus: effect.move }));
				expect(moveTaskToStatus.mock.calls[0][0]).not.toHaveProperty("alwaysConfirm");
			} else {
				effect.check();
			}
		}
	});
});
