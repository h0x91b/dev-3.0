import type { TFunction } from "./i18n";
import { api } from "./rpc";
import { toast } from "./toast";
import { noteWorkInput } from "./user-input-activity";
import { formatRef, parseRefUri } from "../shared/task-refs";
import { taskDeepLinkNav } from "../shared/deep-link";

export interface TaskRefActivateContext {
	t: TFunction;
	/** Project a bare `<seq:N>` / `<pr:N>` belongs to — the project of the text it sits in. */
	contextProjectId?: string;
	/** Task the text belongs to, so an error toast lands on it. */
	taskId?: string;
}

/**
 * Open a `<seq:N>` / `<pr:N>` reference from agent-written text: a task opens in
 * the app (on whichever board holds it), a PR opens on GitHub. The same path
 * serves the terminal, the task panel, the traffic view and markdown.
 */
export async function activateTaskPrRef(uri: string, ctx: TaskRefActivateContext): Promise<void> {
	const { t, contextProjectId, taskId } = ctx;
	const ref = parseRefUri(uri);
	const label = ref ? formatRef(ref) : uri;
	if (!ref) {
		toast.error(t("taskRef.notFound", { ref: label }), { taskId });
		return;
	}
	try {
		const resolved = await api.request.resolveTaskPrRef({ ref: uri, contextProjectId });
		if (!resolved) {
			toast.error(t("taskRef.notFound", { ref: label }), { taskId });
			return;
		}
		if (resolved.kind === "task") {
			window.dispatchEvent(new CustomEvent("rpc:openDeepLink", {
				detail: taskDeepLinkNav(resolved.taskId, resolved.projectId, resolved.status),
			}));
			return;
		}
		if (!resolved.url) {
			toast.error(t("taskRef.prUnknownRepo", { ref: label }), { taskId });
			return;
		}
		window.open(resolved.url, "_blank", "noopener,noreferrer");
	} catch (err) {
		toast.error(t("taskRef.openFailed", { ref: label, error: String(err) }), { taskId });
	}
}

/** A task named by number in the app's own copy (`#43`): its board, and its id when known. */
export interface TaskSeqTarget {
	seq: number;
	projectId: string;
	/** Exact task, when known: a variant group shares one seq. */
	taskId?: string;
}

/**
 * Open a task the UI names as `#N`. The backend resolves the seq on its board (so
 * a finished task lands on its card); a known id names the variant, its status included.
 */
export async function openTaskBySeq(target: TaskSeqTarget, ctx: Omit<TaskRefActivateContext, "contextProjectId">): Promise<void> {
	// Going to a task is work, even from a link inside an agent's dialog: queued requests wait for quiet again.
	noteWorkInput();
	const { t, taskId: errorTaskId } = ctx;
	const label = `#${target.seq}`;
	try {
		const resolved = await api.request.resolveTaskPrRef({
			ref: `seq:${target.seq}`,
			contextProjectId: target.projectId,
			...(target.taskId ? { taskId: target.taskId } : {}),
		});
		if (!resolved || resolved.kind !== "task") {
			toast.error(t("taskRef.notFound", { ref: label }), { taskId: errorTaskId });
			return;
		}
		window.dispatchEvent(new CustomEvent("rpc:openDeepLink", {
			detail: taskDeepLinkNav(resolved.taskId, resolved.projectId, resolved.status),
		}));
	} catch (err) {
		toast.error(t("taskRef.openFailed", { ref: label, error: String(err) }), { taskId: errorTaskId });
	}
}
