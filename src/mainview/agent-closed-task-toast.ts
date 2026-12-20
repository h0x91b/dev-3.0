import type { AgentClosedTaskPayload, ClosedTaskEnd } from "../shared/agent-closed-task";
import type { AgentToastEnd } from "./agent-message-toast";
import { variantSeqLabel } from "./agent-message-toast";
import type { TFunction } from "./i18n";
import type { ToastOpts } from "./toast";

/** Closures that arrived together, from one closer, ending in one status. */
export interface ClosedTaskGroup {
	status: AgentClosedTaskPayload["status"];
	by: AgentClosedTaskPayload["by"];
	tasks: AgentClosedTaskPayload[];
}

/** Arrivals this close together are one event: a bulk `--force` lands a row at a time. */
export const CLOSED_TASK_BATCH_QUIET_MS = 1500;
/** A steady trickle still gets its toast: the batch flushes at the latest after this. */
export const CLOSED_TASK_BATCH_MAX_MS = 5000;
/** Tasks named in a grouped toast's message and actions; the rest are counted. */
const LISTED_TASKS = 3;

function groupKey(p: AgentClosedTaskPayload): string {
	// Self and outside closures carry no closer task, so they group per board: the
	// source line then names that board.
	const closer = p.by.kind === "task" ? `task:${p.by.taskId}` : `${p.by.kind}:${p.projectId}`;
	return `${p.status}|${closer}`;
}

/**
 * Collects `agentClosedTask` pushes into groups and flushes them once arrivals go
 * quiet, so ten tasks closed by one bulk command raise one toast, not ten.
 */
export function createClosedTaskBatcher(onFlush: (groups: ClosedTaskGroup[]) => void) {
	let pending = new Map<string, ClosedTaskGroup>();
	let quietTimer: ReturnType<typeof setTimeout> | null = null;
	let maxTimer: ReturnType<typeof setTimeout> | null = null;

	function flush(): void {
		if (quietTimer) clearTimeout(quietTimer);
		if (maxTimer) clearTimeout(maxTimer);
		quietTimer = maxTimer = null;
		const groups = [...pending.values()];
		pending = new Map();
		if (groups.length) onFlush(groups);
	}

	return {
		add(payload: AgentClosedTaskPayload): void {
			const key = groupKey(payload);
			const group = pending.get(key) ?? { status: payload.status, by: payload.by, tasks: [] };
			if (!group.tasks.some((t) => t.taskId === payload.taskId)) group.tasks.push(payload);
			pending.set(key, group);
			if (quietTimer) clearTimeout(quietTimer);
			quietTimer = setTimeout(flush, CLOSED_TASK_BATCH_QUIET_MS);
			maxTimer ??= setTimeout(flush, CLOSED_TASK_BATCH_MAX_MS);
		},
		flush,
		dispose(): void {
			if (quietTimer) clearTimeout(quietTimer);
			if (maxTimer) clearTimeout(maxTimer);
			quietTimer = maxTimer = null;
			pending = new Map();
		},
	};
}

export interface ClosedTaskToastDeps {
	t: TFunction;
	projectName: (projectId: string) => string | undefined;
	openEnd: (end: AgentToastEnd) => void;
}

function toEnd(task: ClosedTaskEnd, projectName?: string): AgentToastEnd {
	return { taskId: task.taskId, projectId: task.projectId, seq: variantSeqLabel(task.seq, task.variantIndex), title: task.title, projectName };
}

/** `#seq · project · title`, the §5.7 task source line, with a variant's `-N` kept. */
function sourceLine(end: AgentToastEnd, project: string | undefined): string {
	return [`#${end.seq}`, project, end.title].filter(Boolean).join(" · ");
}

function describe(end: AgentToastEnd): string {
	return [`#${end.seq}`, end.title].filter(Boolean).join(" ");
}

/**
 * One toast for a group of closures. A single task: the source line names it and a
 * click opens its card; the closer is one action. Several: the source line names
 * the closer (or the board), a click opens the closer, and the first tasks are
 * listed and offered as actions. Completed is `success`; cancelled is `info`,
 * because a cancel is not a failure.
 */
export function closedTaskToast(
	group: ClosedTaskGroup,
	{ t, projectName, openEnd }: ClosedTaskToastDeps,
): { variant: "success" | "info"; message: string; opts: ToastOpts } {
	const { status, by, tasks } = group;
	const variant = status === "completed" ? "success" : "info";
	const verb = status === "completed" ? "completed" : "cancelled";
	const closer = by.kind === "task" ? toEnd(by) : null;
	const closerAction = closer
		? [{ label: `#${closer.seq}`, ariaLabel: t("toast.taskClosed.openCloser", { task: describe(closer) }), emphasis: true, onClick: () => openEnd(closer) }]
		: [];
	const ends = tasks.map((task) => toEnd(task));

	if (ends.length === 1) {
		const end = ends[0]!;
		const task = tasks[0]!;
		const message = closer
			? t(`toast.taskClosed.${verb}By`, { seq: closer.seq, title: closer.title ?? "" })
			: t(`toast.taskClosed.${verb}${by.kind === "self" ? "Self" : "Outside"}`);
		return {
			variant,
			message,
			opts: {
				context: sourceLine(end, projectName(task.projectId)),
				clickLabel: t("toast.taskClosed.openTask", { task: describe(end) }),
				onClick: () => openEnd(end),
				actions: closerAction,
			},
		};
	}

	const listed = ends.slice(0, LISTED_TASKS);
	const rest = ends.length - listed.length;
	const list = [listed.map(describe).join(", "), rest > 0 ? t.plural("toast.taskClosed.more", rest) : ""].filter(Boolean).join(" ");
	const kind = closer ? "By" : by.kind === "self" ? "Self" : "Outside";
	const message = t.plural(`toast.taskClosed.${verb}Many${kind}`, ends.length, {
		list,
		...(closer ? { seq: closer.seq, title: closer.title ?? "" } : {}),
	});
	const taskActions = listed.map((end) => ({
		label: `#${end.seq}`,
		ariaLabel: t("toast.taskClosed.openTask", { task: describe(end) }),
		onClick: () => openEnd(end),
	}));
	const boardId = tasks[0]!.projectId;
	return {
		variant,
		message,
		opts: closer
			? {
				context: sourceLine(closer, projectName(closer.projectId)),
				clickLabel: t("toast.taskClosed.openCloser", { task: describe(closer) }),
				onClick: () => openEnd(closer),
				actions: taskActions,
			}
			: { projectId: boardId, actions: taskActions },
	};
}
