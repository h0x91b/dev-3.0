import { afterEach, describe, expect, it, vi } from "vitest";
import type { Task } from "../../../shared/types";

const settings = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock("../../settings", () => ({ loadSettingsSync: () => settings.value }));

import { adoptDefaultDev3Launch } from "../default-dev3-launch";
import { setOwnHarnessEnabled } from "../../harness-visibility";
import type { LifecycleEvent } from "../events";

const todo = { id: "t1", status: "todo", worktreePath: null } as unknown as Task;
const start: LifecycleEvent = { type: "moveRequested", target: { status: "in-progress", customColumnId: null }, explicitLaunch: true };

afterEach(() => setOwnHarnessEnabled(false));

describe("a start on the Settings default when it is dev3", () => {
	it("makes the task a dev3 variant in the write that starts it, with the default mode or Never ask", () => {
		setOwnHarnessEnabled(true);
		settings.value = { defaultAgentId: "builtin-dev3", defaultConfigId: "dev3-ask-changes|model=anthropic/x" };
		const adopted = adoptDefaultDev3Launch(todo, start);
		expect(adopted.task).toMatchObject({ agentId: "builtin-dev3", configId: "dev3-ask-changes|model=anthropic/x" });
		expect(adopted.event).toMatchObject({ taskPatch: { agentId: "builtin-dev3", configId: "dev3-ask-changes|model=anthropic/x" } });
		settings.value = { defaultAgentId: "builtin-dev3", defaultConfigId: "claude-default" };
		expect(adoptDefaultDev3Launch(todo, start).task.configId).toBe("dev3-never-ask");
	});

	it("leaves everything else alone: another default, a picked agent, a started task, a non-active target, the switch off", () => {
		setOwnHarnessEnabled(true);
		settings.value = { defaultAgentId: "builtin-dev3" };
		const unchanged = (task: Task, event: LifecycleEvent) => expect(adoptDefaultDev3Launch(task, event)).toEqual({ task, event });
		unchanged({ ...todo, agentId: "builtin-claude" }, start);
		unchanged(todo, { ...start, taskPatch: { agentId: "builtin-codex" } } as LifecycleEvent);
		unchanged({ ...todo, worktreePath: "/wt" }, start);
		unchanged({ ...todo, status: "review-by-user" } as Task, start);
		unchanged(todo, { type: "moveRequested", target: { status: "completed", customColumnId: null } });
		settings.value = { defaultAgentId: "builtin-claude" };
		unchanged(todo, start);
		setOwnHarnessEnabled(false);
		settings.value = { defaultAgentId: "builtin-dev3" };
		unchanged(todo, start);
	});
});
