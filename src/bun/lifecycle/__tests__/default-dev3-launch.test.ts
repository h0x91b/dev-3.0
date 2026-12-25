import { afterEach, describe, expect, it, vi } from "vitest";
import type { Task } from "../../../shared/types";

const settings = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock("../../settings", () => ({ loadSettingsSync: () => settings.value }));

import { adoptDefaultDev3Launch, stampForeignBypass } from "../default-dev3-launch";
import { setOwnHarnessEnabled } from "../../harness-visibility";
import type { LifecycleEvent } from "../events";

const todo = { id: "t1", status: "todo", worktreePath: null } as unknown as Task;
const start: LifecycleEvent = { type: "moveRequested", target: { status: "in-progress", customColumnId: null }, explicitLaunch: true };

afterEach(() => setOwnHarnessEnabled(false));

describe("a start on the Settings default when it is dev3", () => {
	it("makes the task a dev3 variant in the write that starts it, with the default mode or Never ask", () => {
		setOwnHarnessEnabled(true);
		settings.value = { defaultAgentId: "builtin-claude", defaultLaunchAgentId: "builtin-dev3", defaultLaunchConfigId: "dev3-ask-changes|model=anthropic/x" };
		const adopted = adoptDefaultDev3Launch(todo, start);
		expect(adopted.task).toMatchObject({ agentId: "builtin-dev3", configId: "dev3-ask-changes|model=anthropic/x" });
		expect(adopted.event).toMatchObject({ taskPatch: { agentId: "builtin-dev3", configId: "dev3-ask-changes|model=anthropic/x" } });
		settings.value = { defaultAgentId: "builtin-claude", defaultLaunchAgentId: "builtin-dev3", defaultLaunchConfigId: "claude-default" };
		expect(adoptDefaultDev3Launch(todo, start).task.configId).toBe("dev3-never-ask");
	});

	it("defaults only starting coordinators to bypass, retaining explicit choices", () => {
		setOwnHarnessEnabled(true);
		settings.value = { defaultAgentId: "builtin-claude", defaultLaunchAgentId: "builtin-dev3", defaultLaunchConfigId: "dev3-ask-changes|model=mock/x" };
		const coordinator: Task = { ...todo, taskType: "coordinator" };
		expect(adoptDefaultDev3Launch(coordinator, start, true).task.configId).toBe("dev3-never-ask|model=mock/x");
		// Its own setting means a terminal agent, or dev3 cannot start: the ordinary dev3 default does not apply to it.
		expect(adoptDefaultDev3Launch(coordinator, start, false)).toEqual({ task: coordinator, event: start });
		const picked = (configId: string | null): LifecycleEvent => ({
			type: "moveRequested", target: { status: "in-progress", customColumnId: null },
			taskPatch: { agentId: "builtin-dev3", configId },
		});
		expect(adoptDefaultDev3Launch(coordinator, picked(null)).event).toMatchObject({ taskPatch: { configId: "dev3-never-ask|model=mock/x" } });
		settings.value = { ...settings.value, coordinatorLaunchAgentId: "builtin-dev3", coordinatorLaunchConfigId: "dev3-ask-changes|model=mock/y" };
		expect(adoptDefaultDev3Launch(coordinator, start, true).task.configId).toBe("dev3-ask-changes|model=mock/y");
		expect(adoptDefaultDev3Launch(coordinator, picked("dev3-ask-changes")).task.configId).toBe("dev3-ask-changes");
		const existing = { ...coordinator, agentId: "builtin-dev3", configId: "dev3-ask-changes", worktreePath: "/existing" };
		expect(adoptDefaultDev3Launch(existing, start)).toEqual({ task: existing, event: start });
	});
});

describe("a chat starting on someone else's code", () => {
	const ASK = "dev3-ask-changes|model=mock/x";
	const NEVER = "dev3-never-ask|model=mock/x";
	const foreign: Task = { ...todo, foreignCode: true };
	const pick = (configId: string | null, agentId = "builtin-dev3"): LifecycleEvent => ({ ...start, taskPatch: { agentId, configId } }) as LifecycleEvent;
	const launch = (task: Task, event: LifecycleEvent) => {
		const adopted = stampForeignBypass(adoptDefaultDev3Launch(task, event, true));
		const next = { ...adopted.task, ...(adopted.event as { taskPatch?: Partial<Task> }).taskPatch };
		return { configId: next.configId ?? null, bypass: next.foreignBypass === true };
	};
	const preset = (configId: string | null) => ({ defaultAgentId: "builtin-claude", ...(configId ? { defaultLaunchAgentId: "builtin-dev3", defaultLaunchConfigId: configId } : {}) });

	it.each(["standard", "pr-review", "coordinator"] as const)("starts a %s task in bypass unless Settings or this launch says ask", (taskType) => {
		setOwnHarnessEnabled(true);
		const task = { ...foreign, taskType } as Task;
		for (const saved of [null, ASK, NEVER]) {
			settings.value = preset(saved);
			expect(launch(task, pick(NEVER)), `${saved} + never`).toEqual({ configId: NEVER, bypass: true });
			expect(launch(task, pick(ASK)), `${saved} + ask`).toEqual({ configId: ASK, bypass: false });
			const fallback = saved ?? "dev3-never-ask";
			expect(launch(task, pick(null)), `${saved} + nothing picked`).toEqual({ configId: fallback, bypass: fallback !== ASK });
			if (saved) expect(launch(task, start), `${saved} + default agent`).toEqual({ configId: saved, bypass: saved !== ASK });
		}
	});

	it("never loosens an old chat by reopening or moving it, only by a mode picked in the launch dialog", () => {
		setOwnHarnessEnabled(true);
		settings.value = preset(NEVER);
		const old = { ...foreign, status: "completed", agentId: "builtin-dev3", configId: NEVER, worktreePath: "/wt" } as Task;
		for (const task of [old, { ...old, status: "review-by-user" } as Task]) expect(stampForeignBypass({ task, event: start })).toEqual({ task, event: start });
		expect(launch(old, pick(NEVER)).bypass).toBe(true);
		expect(launch({ ...old, foreignBypass: true }, start).bypass).toBe(true);
		expect(launch({ ...old, foreignBypass: true }, pick(ASK)).bypass).toBe(false);
		// Back in To Do, a second start decides afresh.
		expect(launch({ ...foreign, agentId: "builtin-dev3", configId: NEVER, foreignBypass: true }, pick(ASK))).toEqual({ configId: ASK, bypass: false });
	});
});

