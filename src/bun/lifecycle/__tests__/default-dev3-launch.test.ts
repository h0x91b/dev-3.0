import { afterEach, describe, expect, it, vi } from "vitest";
import type { Task } from "../../../shared/types";

const settings = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock("../../settings", () => ({ loadSettingsSync: () => settings.value }));

import { adoptDefaultDev3Launch, adoptDev3Launch, stampDev3LaunchAccount, stampForeignBypass } from "../default-dev3-launch";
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

	it("marks nothing on own code or a terminal agent", () => {
		setOwnHarnessEnabled(true);
		settings.value = preset(null);
		expect(launch(todo, pick(NEVER))).toEqual({ configId: NEVER, bypass: false });
		expect(launch(foreign, pick("claude-default", "builtin-claude"))).toEqual({ configId: "claude-default", bypass: false });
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

describe("someone else's code on an account Auto chose", () => {
	afterEach(() => {
		vi.doUnmock("../../dev3-launch-accounts");
		vi.doUnmock("../../rpc-handlers/harness-conversation");
	});

	it.each([["dev3-never-ask|model=mock/x", true], ["dev3-ask-changes|model=mock/x", false]])("starts %s in that mode on the routed account, with Auto's reason kept", async (configId, bypass) => {
		const accountPick = { reason: { code: "only" }, at: "2026-12-23T10:00:00Z", subscriptionAccountId: "acc-1" };
		vi.doMock("../../dev3-launch-accounts", () => ({ routeDev3Launch: async ([variant]: object[]) => ({ variants: [{ ...variant, accountId: "acc-1", accountPick }], release: () => {} }) }));
		vi.doMock("../../rpc-handlers/harness-conversation", () => ({ dev3LaunchAccount: async (id: string) => ({ id, label: "One" }) }));
		const { event } = await adoptDev3Launch({ ...todo, foreignCode: true }, { ...start, taskPatch: { agentId: "builtin-dev3", configId, accountId: "auto" } } as LifecycleEvent);
		const { taskPatch } = event as { taskPatch: Partial<Task> };
		expect(taskPatch).toMatchObject({ configId, accountId: "acc-1", accountLabel: "One", accountPick });
		expect(taskPatch.foreignBypass === true).toBe(bypass);
	});
});

describe("a start with no dialog while Settings says Auto", () => {
	const MODEL = "dev3-ask-changes|model=mock/x";
	const routed = vi.fn(async ([variant]: object[]) => ({ variants: [{ ...variant, accountId: "acc-1", accountPick: { subscriptionAccountId: "acc-1" } }], release: () => {} }));
	const startWith = async (task: Partial<Task>, taskPatch: object = {}) => {
		vi.resetModules();
		routed.mockClear();
		vi.doMock("../../dev3-launch-accounts", () => ({ routeDev3Launch: routed }));
		vi.doMock("../../rpc-handlers/harness-conversation", () => ({ dev3LaunchAccount: async (id: string | null) => ({ id: id ?? "registry", label: "One" }) }));
		(await import("../../harness-visibility")).setOwnHarnessEnabled(true);
		settings.value = { defaultAgentId: "builtin-claude", defaultLaunchAgentId: "builtin-dev3", defaultLaunchConfigId: MODEL, defaultLaunchAccountId: "auto" };
		const { event } = await (await import("../default-dev3-launch")).adoptDev3Launch({ ...todo, ...task }, { ...start, taskPatch } as LifecycleEvent);
		return (event as { taskPatch: Partial<Task> }).taskPatch;
	};
	afterEach(() => {
		vi.doUnmock("../../dev3-launch-accounts");
		vi.doUnmock("../../rpc-handlers/harness-conversation");
	});

	it("balances at that start, for the default and for a dev3 pick with no account", async () => {
		expect(await startWith({})).toMatchObject({ agentId: "builtin-dev3", configId: MODEL, accountId: "acc-1" });
		expect(routed).toHaveBeenCalledWith([expect.objectContaining({ configId: MODEL, accountId: "auto" })], expect.anything());
		expect(await startWith({}, { agentId: "builtin-dev3", configId: "dev3-never-ask" })).toMatchObject({ configId: "dev3-never-ask|model=mock/x", accountId: "acc-1" });
	});

	it("leaves an account the launch or the task names alone", async () => {
		expect(await startWith({}, { agentId: "builtin-dev3", configId: MODEL, accountId: "mine" })).toMatchObject({ accountId: "mine" });
		expect(await startWith({ agentId: "builtin-dev3", configId: MODEL, accountId: "mine" })).toMatchObject({ accountId: "mine" });
		expect(routed).not.toHaveBeenCalled();
	});
});

describe("a coordinator that starts with no dialog", () => {
	const coordinator: Task = { ...todo, taskType: "coordinator" };
	const startOn = async (saved: Record<string, unknown>, block: string | null) => {
		vi.resetModules();
		vi.doMock("../../agents", () => ({ getAllAgents: async () => [{ id: "builtin-claude" }, { id: "builtin-codex" }] }));
		vi.doMock("../../harness/accounts", () => ({ harnessComposerAccounts: () => ({ accounts: block ? [] : [{ id: "acct", label: "Work", email: null, signedIn: true }], activeId: null }) }));
		vi.doMock("../../rpc-handlers/harness-conversation", () => ({
			dev3LaunchAccount: async () => ({ id: "acct", label: "Work" }),
			harnessConversationHandlers: { listHarnessModels: async () => [{ provider: "mock", id: "x", name: "X", isDefault: true }] },
		}));
		(await import("../../harness-visibility")).setOwnHarnessEnabled(true);
		settings.value = { defaultAgentId: "builtin-claude", ...saved };
		return (await (await import("../default-dev3-launch")).adoptDev3Launch(coordinator, start)).event as { taskPatch?: Partial<Task> };
	};

	it("follows the setting: dev3 with its account by default, a terminal pick untouched, the fallback when dev3 cannot start", async () => {
		expect((await startOn({}, null)).taskPatch).toMatchObject({ agentId: "builtin-dev3", configId: "dev3-never-ask", accountId: "acct" });
		expect((await startOn({ coordinatorAgentId: "gone" }, null)).taskPatch).toMatchObject({ agentId: "builtin-dev3" });
		// No patch: `launchTaskPty` applies the terminal agent. The ordinary dev3 default never takes its place.
		const dev3Default = { defaultLaunchAgentId: "builtin-dev3" };
		expect(await startOn({ ...dev3Default, coordinatorAgentId: "builtin-codex" }, null)).toEqual(start);
		expect(await startOn(dev3Default, "no-account")).toEqual(start);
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

	it("stamps what pays for an account picked now, and does not guess for one the task already held", async () => {
		const resolve = async (id: string | null | undefined) => ({ id: id ?? work.id, label: "Work", signIns: [{ provider: "anthropic", type: "api_key" as const }] });
		const now = await stampDev3LaunchAccount({ task: todo, event: dialogStart({ configId: "dev3-never-ask|model=anthropic/opus" }) }, resolve);
		expect(now.task.harnessPayment).toMatchObject({ accountId: "acct-work", provider: "anthropic", kind: "api" });
		const held = { ...todo, accountId: "acct-work", agentId: "builtin-dev3", configId: "dev3-never-ask|model=anthropic/opus" } as Task;
		expect((await stampDev3LaunchAccount({ task: held, event: start }, resolve)).task.harnessPayment).toBeNull();
		const paid = { accountId: "acct-work", provider: "anthropic", kind: "subscription" as const, at: "x" };
		expect((await stampDev3LaunchAccount({ task: { ...held, harnessPayment: paid }, event: start }, resolve)).task.harnessPayment).toEqual(paid);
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
