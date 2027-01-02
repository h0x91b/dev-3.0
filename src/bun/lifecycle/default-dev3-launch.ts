import { ACTIVE_STATUSES, isCoordinatorTask, type Task } from "../../shared/types";
import { coordinatorDev3Config, dev3Start } from "../../shared/coordinator-launch";
import { isAutoAccountId } from "../../shared/agent-accounts";
import { paymentNow, type HarnessSignInKind } from "../../shared/harness-accounts";
import { DEV3_AGENT_ID, foreignBypassFor, isDev3Variant, launchDefault, onDefaultDev3Account, parseDev3ConfigId, savedDev3Config } from "../../shared/dev3-agent";
import { subscriptionsAtStart } from "../harness/provider-defaults";
import { isOwnHarnessEnabled } from "../harness-visibility";
import { createLogger } from "../logger";
import { loadSettingsSync } from "../settings";
import type { LifecycleEvent, LifecycleTaskPatch } from "./events";

const log = createLogger("dev3-launch");

type Adopted = { task: Task; event: LifecycleEvent };

/** A start from To Do: the one write in which a task may still become, or be fixed as, a dev3 variant. */
function startsFromTodo(task: Task, event: LifecycleEvent): event is Extract<LifecycleEvent, { type: "moveRequested" }> {
	if (event.type !== "moveRequested" || task.status !== "todo" || task.worktreePath) return false;
	const target = event.target.status;
	return !!target && ACTIVE_STATUSES.includes(target);
}

function withPatch({ task, event }: Adopted, patch: LifecycleTaskPatch): Adopted {
	if (event.type !== "moveRequested") return { task, event };
	const launchPatch = { ...(patch.agentId !== undefined ? { agentId: patch.agentId } : {}), ...(patch.configId !== undefined ? { configId: patch.configId } : {}) };
	return {
		task: { ...task, ...patch },
		event: {
			...event,
			taskPatch: { ...event.taskPatch, ...patch },
			...(event.preparation ? { preparation: { ...event.preparation, launch: { ...event.preparation.launch, ...launchPatch } } } : {}),
		},
	};
}

/**
 * A start from To Do that names no agent runs the Settings default. When that default is dev3, the task becomes a dev3
 * variant in the very write that starts it (the only moment it may: `applyTaskUpdate`), so no terminal path ever
 * resolves an agent with no command. While Own harness is off the dev3 default counts as unset: the terminal default runs.
 * A coordinator follows its own setting instead (`coordinatorOnDev3`); when that is a terminal agent, `launchTaskPty` applies it.
 */
export function adoptDefaultDev3Launch(task: Task, event: LifecycleEvent, coordinatorOnDev3 = false): Adopted {
	if (!startsFromTodo(task, event)) return { task, event };
	const agentId = event.taskPatch?.agentId ?? task.agentId;
	if (agentId) {
		if (agentId !== DEV3_AGENT_ID || !isCoordinatorTask(task)) return { task, event };
		const picked = event.taskPatch?.configId ?? (isDev3Variant(task) ? task.configId : null);
		return withPatch({ task, event }, { configId: coordinatorDev3Config(picked, loadSettingsSync(), task.foreignCode) });
	}
	// An automation settled its agent before this (`automation-launch.ts`): unnamed here means the terminal default.
	if (event.preparation?.launch.label === "automation") return { task, event };
	const settings = loadSettingsSync();
	if (isCoordinatorTask(task)) {
		if (!coordinatorOnDev3) return { task, event };
		return withPatch({ task, event }, { agentId: DEV3_AGENT_ID, configId: coordinatorDev3Config(event.taskPatch?.configId, settings, task.foreignCode) });
	}
	const launch = launchDefault(settings, isOwnHarnessEnabled());
	if (launch.agentId !== DEV3_AGENT_ID) return { task, event };
	return withPatch({ task, event }, { agentId: launch.agentId, configId: launch.configId });
}

/**
 * Marks a chat on someone else's code that starts in Bypass: a start from To Do, or a launch dialog's pick for a task being
 * reopened. A start with no mode at all takes the Settings one, else Bypass. A reopen with no pick keeps the mark it has, so an update or a resume never loosens an old chat.
 */
export function stampForeignBypass({ task, event }: Adopted): Adopted {
	if (event.type !== "moveRequested") return { task, event };
	const picked = event.taskPatch?.agentId === DEV3_AGENT_ID && event.taskPatch.configId != null;
	if (!startsFromTodo(task, event) && !picked) return { task, event };
	const starting = { ...task, ...event.taskPatch };
	const dev3 = isDev3Variant(starting);
	const missing = dev3 && task.foreignCode && !starting.configId ? { configId: savedDev3Config(loadSettingsSync()) } : {};
	const foreignBypass = dev3 ? foreignBypassFor(missing.configId ?? starting.configId, task.foreignCode) : undefined;
	return foreignBypass === task.foreignBypass && !missing.configId ? { task, event } : withPatch({ task, event }, { ...missing, foreignBypass });
}

/**
 * Fixes a starting dev3 variant's account in the same write, with the setting of every provider: unstamped, it would
 * follow every later change of them, a silent account switch mid-task (review-2582 B1).
 */
export async function stampDev3LaunchAccount(
	adopted: Adopted,
	resolve: (pickedId: string) => Promise<{ id: string; label: string | null; signIns?: readonly HarnessSignInKind[] } | null>,
): Promise<Adopted> {
	const { task, event } = adopted;
	if (!startsFromTodo(task, event)) return adopted;
	// The launch names its agent and account in the patch; the record still holds the To Do values.
	const starting = { ...task, ...event.taskPatch };
	if (!isDev3Variant(starting)) return adopted;
	const account = typeof starting.accountId === "string" ? await resolve(starting.accountId) : null;
	// No model yet, or every subscription at its limit: its chat settles it.
	if (!account) return withPatch(adopted, { harnessSubscriptions: subscriptionsAtStart(starting) });
	// An account the record already held was chosen earlier: what paid then is not read off its sign-in now.
	const earlier = task.accountId === account.id && event.taskPatch?.accountId === undefined;
	const known = starting.harnessPayment?.accountId === account.id ? starting.harnessPayment : null;
	const payment = known ?? (earlier || starting.harnessPayment === null ? null : paymentNow(account.id, parseDev3ConfigId(starting.configId)?.model?.provider, account.signIns));
	const patch = { accountId: account.id, accountLabel: account.label, harnessPayment: payment };
	return withPatch(adopted, { ...patch, harnessSubscriptions: subscriptionsAtStart({ ...starting, ...patch }) });
}

/** A dev3 start that names no model takes the default one, and a coordinator the account picked for coordinators. */
function adoptDefaultDev3Account(adopted: Adopted): Adopted {
	const { task, event } = adopted;
	if (!startsFromTodo(task, event)) return adopted;
	const { agentId = null, configId = null, accountId } = { ...task, ...event.taskPatch };
	const named = { agentId, configId, accountId };
	const variant = onDefaultDev3Account(named, dev3Start(loadSettingsSync(), { coordinator: isCoordinatorTask(task), foreignCode: task.foreignCode }));
	return variant === named ? adopted : withPatch(adopted, { configId: variant.configId, ...(variant.accountId == null ? {} : { accountId: variant.accountId }) });
}

/** A start that skipped the launch dialogs' own check still names Auto or no account: it is settled here, or the start is refused. */
async function settleDev3Account(adopted: Adopted): Promise<Adopted> {
	const { task, event } = adopted;
	if (!startsFromTodo(task, event)) return adopted;
	const { agentId, configId, accountId, harnessThinkingLevel } = { ...task, ...event.taskPatch };
	if (!isDev3Variant({ agentId }) || (accountId != null && !isAutoAccountId(accountId))) return adopted;
	const { routeDev3Launch } = await import("../dev3-launch-accounts");
	const { variants: [routed] } = await routeDev3Launch([{ agentId, configId, accountId }], { harnessThinkingLevel, projectId: task.projectId });
	return withPatch(adopted, { configId: routed.configId, accountId: routed.accountId, accountPick: routed.accountPick, harnessPayment: routed.harnessPayment });
}

/** Asked only for a coordinator that starts with no agent named. */
async function settleCoordinator(task: Task, event: LifecycleEvent): Promise<boolean> {
	if (!isCoordinatorTask(task) || !startsFromTodo(task, event) || !isOwnHarnessEnabled() || (event.taskPatch?.agentId ?? task.agentId)) return false;
	const [{ getAllAgents }, { coordinatorStartsOnDev3 }] = await Promise.all([import("../agents"), import("../coordinator-dev3-readiness")]);
	const agents = await getAllAgents().catch((error: unknown) => {
		log.warn("Could not check the coordinator agent", { taskId: task.id.slice(0, 8), error: String(error) });
		return null;
	});
	return coordinatorStartsOnDev3(loadSettingsSync(), agents, task);
}

export async function adoptDev3Launch(task: Task, event: LifecycleEvent): Promise<Adopted> {
	const adopted = stampForeignBypass(await settleDev3Account(adoptDefaultDev3Account(adoptDefaultDev3Launch(task, event, await settleCoordinator(task, event)))));
	const patchAgent = adopted.event.type === "moveRequested" ? adopted.event.taskPatch?.agentId : undefined;
	if (!isDev3Variant({ agentId: patchAgent ?? adopted.task.agentId })) return adopted;
	const { dev3LaunchAccount } = await import("../rpc-handlers/harness-conversation");
	try {
		return await stampDev3LaunchAccount(adopted, dev3LaunchAccount);
	} catch (error) {
		// The registry fails closed when unreadable. The start still goes ahead; the first turn stamps it or says why not.
		log.warn("Could not fix a starting dev3 variant's account", { taskId: task.id.slice(0, 8), error: String(error) });
		return adopted;
	}
}
