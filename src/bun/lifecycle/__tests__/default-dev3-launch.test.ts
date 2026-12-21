import { afterEach, describe, expect, it, vi } from "vitest";
import type { Task } from "../../../shared/types";

const settings = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock("../../settings", () => ({ loadSettingsSync: () => settings.value }));

import { adoptDefaultDev3Launch, stampDev3LaunchAccount } from "../default-dev3-launch";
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

	it("defaults only starting coordinators to bypass, retaining explicit choices and foreign restrictions", () => {
		setOwnHarnessEnabled(true);
		settings.value = { defaultAgentId: "builtin-claude", defaultLaunchAgentId: "builtin-dev3", defaultLaunchConfigId: "dev3-ask-changes|model=mock/x" };
		const coordinator: Task = { ...todo, taskType: "coordinator" };
		expect(adoptDefaultDev3Launch(coordinator, start).task.configId).toBe("dev3-never-ask|model=mock/x");
		const picked = (configId: string | null): LifecycleEvent => ({
			type: "moveRequested", target: { status: "in-progress", customColumnId: null },
			taskPatch: { agentId: "builtin-dev3", configId },
		});
		expect(adoptDefaultDev3Launch(coordinator, picked(null)).event).toMatchObject({ taskPatch: { configId: "dev3-never-ask" } });
		expect(adoptDefaultDev3Launch(coordinator, picked("dev3-ask-changes")).task.configId).toBe("dev3-ask-changes");
		expect(adoptDefaultDev3Launch({ ...coordinator, foreignCode: true }, picked("dev3-never-ask|model=mock/x")).task.configId).toBe("dev3-ask-changes|model=mock/x");
		const existing = { ...coordinator, agentId: "builtin-dev3", configId: "dev3-ask-changes", worktreePath: "/existing" };
		expect(adoptDefaultDev3Launch(existing, start)).toEqual({ task: existing, event: start });
	});

	it("leaves everything else alone: another default, a picked agent, a started task, a non-active target, an automation, the switch off", () => {
		setOwnHarnessEnabled(true);
		settings.value = { defaultAgentId: "builtin-claude", defaultLaunchAgentId: "builtin-dev3" };
		const unchanged = (task: Task, event: LifecycleEvent) => expect(adoptDefaultDev3Launch(task, event)).toEqual({ task, event });
		unchanged({ ...todo, agentId: "builtin-claude" }, start);
		unchanged(todo, { ...start, taskPatch: { agentId: "builtin-codex" } } as LifecycleEvent);
		unchanged({ ...todo, worktreePath: "/wt" }, start);
		unchanged({ ...todo, status: "review-by-user" } as Task, start);
		unchanged(todo, { type: "moveRequested", target: { status: "completed", customColumnId: null } });
		unchanged(todo, { ...start, preparation: { launch: { label: "automation", agentId: null, configId: null } } } as LifecycleEvent);
		settings.value = { defaultAgentId: "builtin-claude" };
		unchanged(todo, start);
		// Off: the dev3 launch default counts as unset, so the terminal default runs.
		setOwnHarnessEnabled(false);
		settings.value = { defaultAgentId: "builtin-claude", defaultLaunchAgentId: "builtin-dev3" };
		unchanged(todo, start);
	});
});

describe("a starting dev3 variant's account", () => {
	const work = { id: "acct-work", label: "Work" };
	const resolver = (registry: Record<string, string>, defaultId: string | null) => vi.fn(async (picked: string | null | undefined) => {
		const id = picked ?? defaultId;
		return id ? { id, label: registry[id] ?? null } : null;
	});
	const dialogStart = (patch: Record<string, unknown>) => ({ ...start, taskPatch: { agentId: "builtin-dev3", configId: "dev3-never-ask", ...patch } }) as LifecycleEvent;

	it("is fixed at launch to the default of that moment, id and label, when none was picked", async () => {
		const resolve = resolver({ [work.id]: work.label }, work.id);
		const stamped = await stampDev3LaunchAccount({ task: todo, event: dialogStart({}) }, resolve);
		expect(resolve).toHaveBeenCalledWith(null);
		expect(stamped.event).toMatchObject({ taskPatch: { agentId: "builtin-dev3", accountId: "acct-work", accountLabel: "Work" } });
		expect(stamped.task).toMatchObject({ accountId: "acct-work", accountLabel: "Work" });
	});

	it("keeps a picked account and stamps its label", async () => {
		const resolve = resolver({ "acct-home": "Home", [work.id]: work.label }, work.id);
		const stamped = await stampDev3LaunchAccount({ task: todo, event: dialogStart({ accountId: "acct-home" }) }, resolve);
		expect(stamped.event).toMatchObject({ taskPatch: { accountId: "acct-home", accountLabel: "Home" } });
	});

	it("stamps nothing with no account signed in, for a terminal launch, or outside a start from To Do", async () => {
		const none = resolver({}, null);
		const noAccount = { task: todo, event: dialogStart({}) };
		expect(await stampDev3LaunchAccount(noAccount, none)).toBe(noAccount);

		const resolve = resolver({ [work.id]: work.label }, work.id);
		const terminal = { task: todo, event: { ...start, taskPatch: { agentId: "builtin-claude" } } as LifecycleEvent };
		expect(await stampDev3LaunchAccount(terminal, resolve)).toBe(terminal);
		const reopen = { task: { ...todo, status: "completed", agentId: "builtin-dev3" } as Task, event: start };
		expect(await stampDev3LaunchAccount(reopen, resolve)).toBe(reopen);
		expect(resolve).not.toHaveBeenCalled();
	});
});
