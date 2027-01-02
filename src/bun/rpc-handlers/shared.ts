// Re-export all pure helpers (no electrobun/bun:ffi dependencies)
export {
	log,
	escapeForDoubleQuotes,
	shellQuote,
	getScriptShellPath,
	buildScriptRunnerCommand,
	buildGeneratedScriptRunnerCommand,
	writeLaunchScript,
	buildEnvExports,
	portableReadKey,
	buildCmdScript,
	resolveBinaryPath,
	bundledTmuxCandidates,
	tmuxSearchPaths,
	setPushMessage,
	getPushMessage,
	getPushMessageLocal,
	isActive,
	buildAgentEnv,
	buildTaskLifecycleEnv,
	extractConfigFromParams,
} from "./shared-pure";

// Pure requirement data lives in shared/ so the renderer and unit tests can read
// it without dragging in electrobun; re-exported here for existing importers.
export { getSystemRequirements } from "../../shared/system-requirements";

// ── Electrobun/native-dependent exports ─────────────────────────────

import type { UserProfileNotice } from "../../shared/user-profile";
import { Utils } from "../electrobun-platform";
import { dlopen, FFIType } from "bun:ffi";
import type { AppRPCSchema, CliToastMessageKey, RendererLogLevel, SharedArtifact, SharedImage, Task } from "../../shared/types";
import { type AttentionWords, sayAttention, statusReason } from "../../shared/attention-reasons";
import { getTaskTitle } from "../../shared/types";
import { plainRefs } from "../../shared/task-refs";
import { completionAskAbsorbsMergeOffer } from "../agent-requests";
import { createLogger } from "../logger";
import { postNativeTaskNotification } from "../native-notifications";
import { outboundNotify } from "../notification-transports";
import { log, getPushMessage } from "./shared-pure";
import { isHiddenHarnessTask } from "../harness-visibility";
import { loadSettingsSync } from "../settings";
import type { AgentClosedTaskPayload } from "../../shared/agent-closed-task";

const rendererLog = createLogger("renderer");

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let objcLib: any = null;

function getObjcLib() {
	if (!objcLib) {
		objcLib = dlopen("libobjc.A.dylib", {
			objc_getClass: { args: [FFIType.ptr], returns: FFIType.ptr },
			sel_registerName: { args: [FFIType.ptr], returns: FFIType.ptr },
			objc_msgSend: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.ptr },
		});
	}
	return objcLib;
}

const encodeCStr = (s: string) => Buffer.from(s + "\0");

export function hideAppNative(): void {
	try {
		const objc = getObjcLib();
		const NSApplication = objc.symbols.objc_getClass(encodeCStr("NSApplication"));
		const sharedAppSel = objc.symbols.sel_registerName(encodeCStr("sharedApplication"));
		const hideSel = objc.symbols.sel_registerName(encodeCStr("hide:"));

		const app = objc.symbols.objc_msgSend(NSApplication, sharedAppSel);
		objc.symbols.objc_msgSend(app, hideSel);
	} catch (err) {
		log.error("hideAppNative FFI failed", { error: String(err) });
	}
}

export function logRendererError(params: { description: string; source: "error" | "unhandledrejection" }): void {
	rendererLog.warn(`[${params.source}] ${params.description}`);
}

/**
 * Scoped renderer→backend diagnostic sink. See the schema entry in shared/types.ts
 * for the contract; `tag` namespaces the investigation that emitted the line.
 */
export function logRendererDiagnostic(params: {
	level: RendererLogLevel;
	tag: string;
	message: string;
	extra?: Record<string, string | number | boolean | null>;
}): void {
	const fn = rendererLog[params.level] ?? rendererLog.info;
	fn(`[${params.tag}] ${params.message}`, params.extra);
}


/**
 * Whether the app is currently in the foreground (any window has key focus).
 * The renderer reports this via `setWindowForeground`; `index.ts`'s window-focus
 * hook also flips it true (Electrobun exposes no native "did resign active" signal).
 */
let appForeground = false;

export function setAppForeground(value: boolean): void {
	appForeground = value;
}

export function isAppForeground(): boolean {
	return appForeground;
}

/**
 * The project/task the renderer is currently looking at. Background git pollers
 * (merge detection, PR promotion) blindly iterate every project on disk, which
 * forks a storm of `git fetch` + patch-id processes for worktrees nobody is
 * viewing and stalls the main loop. They consult this so the active board is
 * polled at the normal cadence while everything else is heavily throttled.
 * Reported by the renderer on every route change; null until first report.
 */
let activeContext: { projectId: string | null; taskId: string | null } = { projectId: null, taskId: null };

export function setActiveContext(ctx: { projectId: string | null; taskId: string | null }): void {
	activeContext = { projectId: ctx.projectId ?? null, taskId: ctx.taskId ?? null };
}

export function getActiveContext(): { projectId: string | null; taskId: string | null } {
	return activeContext;
}

/**
 * Streamer-mode privacy, as reported by the renderer (`setStreamerPrivacy`).
 * Streamer mode lives in each client's localStorage, so the renderer is its only
 * authority; the backend keeps the last report purely to drop OS-level
 * notifications for sensitive projects, which no renderer gate can intercept.
 * Nothing is silenced until a client reports — with no client there is no screen.
 */
let streamerPrivacy: { streamerMode: boolean; sensitiveProjectIds: Set<string> } = {
	streamerMode: false,
	sensitiveProjectIds: new Set(),
};

export function setStreamerPrivacy(params: { streamerMode: boolean; sensitiveProjectIds: string[] }): void {
	streamerPrivacy = {
		streamerMode: params.streamerMode,
		sensitiveProjectIds: new Set(params.sensitiveProjectIds),
	};
}

/** True when a notification for this project must be dropped, not queued. */
export function isProjectSilenced(projectId: string | null | undefined): boolean {
	if (!streamerPrivacy.streamerMode || !projectId) return false;
	return streamerPrivacy.sensitiveProjectIds.has(projectId);
}

export interface TerminalFocusToastPayload {
	taskId: string | null;
	projectId: string | null;
	message: string;
	/** Renderer translation key for `message`, which stays the English fallback. */
	messageKey?: CliToastMessageKey;
	/** Values for the `{placeholders}` of `messageKey`. */
	messageParams?: Record<string, string | number>;
	level: "info" | "success" | "error";
	durationMs?: number;
	taskSeq?: number;
	taskTitle?: string;
	projectName?: string;
	/** A click opens the task as its board card, whatever its status or runtime says yet. */
	openAsCard?: true;
}

export interface TerminalFocusAttentionPayload {
	taskId: string;
	/** Owning project — carried solely so a sensitive project's badge can be dropped. */
	projectId: string;
	reason: string;
	/** `questions`: the renderer words the badge itself, `reason` is empty. */
	kind?: "questions";
	/** A questions badge raised before its card could move: the badge outlasts updates of a card that still has this `movedAt`. */
	beforeMoveOf?: string | null;
}

export interface TerminalFocusImagePayload {
	taskId: string;
	projectId: string;
	images: SharedImage[];
	newCount: number;
	/** What the new arrivals are — picks the toast and badge wording. Absent = images. */
	newKind?: "image" | "video" | "audio" | "model" | "media";
	taskSeq?: number;
	taskTitle?: string;
	projectName?: string;
}

export interface TerminalFocusArtifactPayload {
	taskId: string;
	projectId: string;
	artifacts: SharedArtifact[];
	newCount: number;
	dev3Agent: boolean;
	taskSeq?: number;
	taskTitle?: string;
	projectName?: string;
}

export interface AgentMessagePayload {
	/** Receiving task — the click target. */
	taskId: string;
	projectId: string;
	toSeq: number;
	toTitle: string;
	fromSeq: number;
	fromTitle?: string;
	/** Sending task's project, gated alongside the receiver's (see {@link pushAgentMessage}). */
	fromProjectId?: string;
	/** Sending task — the toast's link to the sender. */
	fromTaskId?: string;
	fromVariantIndex?: number;
	toVariantIndex?: number;
	preview: string;
}

export type BranchMergedPayload = AppRPCSchema["bun"]["messages"]["branchMerged"];

type QueuedTerminalNotification =
	| { kind: "task"; task: Task; body: string; projectName?: string }
	| { kind: "agentMessage"; payload: AgentMessagePayload }
	| { kind: "agentClosedTask"; payload: AgentClosedTaskPayload }
	| { kind: "branchMerged"; payload: BranchMergedPayload }
	| { kind: "userProfile"; payload: UserProfileNotice }
	| { kind: "toast"; payload: TerminalFocusToastPayload }
	| { kind: "attention"; payload: TerminalFocusAttentionPayload }
	| { kind: "showImage"; payload: TerminalFocusImagePayload }
	| { kind: "showArtifact"; payload: TerminalFocusArtifactPayload };

export type NotificationSuppressionSource = "terminalImmersive" | "focusMode";

const notificationSuppressionSources = new Set<NotificationSuppressionSource>();
const queuedTerminalNotifications: QueuedTerminalNotification[] = [];

export function isTerminalFocusActive(): boolean {
	return notificationSuppressionSources.has("terminalImmersive");
}

export function isNotificationSuppressed(): boolean {
	return notificationSuppressionSources.size > 0;
}

/**
 * Which modes are currently holding notifications back, in a stable order.
 * `isNotificationSuppressed` answers whether; the notification log records why.
 */
export function activeNotificationSuppression(): NotificationSuppressionSource[] {
	const order: NotificationSuppressionSource[] = ["focusMode", "terminalImmersive"];
	return order.filter((source) => notificationSuppressionSources.has(source));
}

function agentMessageToastsEnabled(): boolean {
	return loadSettingsSync().agentMessageToasts !== false;
}

function flushQueuedNotifications(): void {
	if (isNotificationSuppressed() || queuedTerminalNotifications.length === 0) return;

	const queued = queuedTerminalNotifications.splice(0, queuedTerminalNotifications.length);
	const showAgentMessages = queued.some((notification) => notification.kind === "agentMessage") && agentMessageToastsEnabled();
	for (const notification of queued) {
		if (notification.kind === "task") {
			deliverTaskNotification(notification.task, notification.body, notification.projectName, true);
		} else if (notification.kind === "agentMessage") {
			if (showAgentMessages) getPushMessage()?.("agentMessage", notification.payload);
		} else if (notification.kind === "agentClosedTask") {
			getPushMessage()?.("agentClosedTask", notification.payload);
		} else if (notification.kind === "branchMerged") {
			if (isProjectSilenced(notification.payload.projectId)) continue;
			if (notification.payload.shouldPrompt !== false && completionAskAbsorbsMergeOffer(notification.payload.taskId)) continue;
			getPushMessage()?.("branchMerged", notification.payload);
		} else if (notification.kind === "userProfile") {
			getPushMessage()?.("userProfileNotice", notification.payload);
		} else if (notification.kind === "toast") {
			getPushMessage()?.("cliToast", notification.payload);
		} else if (notification.kind === "attention") {
			getPushMessage()?.("cliAttention", notification.payload);
		} else if (notification.kind === "showImage") {
			getPushMessage()?.("cliShowImage", notification.payload);
		} else {
			getPushMessage()?.("cliShowArtifact", notification.payload);
		}
	}
}

/** Queue or release agent-facing notifications for a renderer-owned mode. */
export function setNotificationSuppressed(source: NotificationSuppressionSource, active: boolean): void {
	if (active) {
		notificationSuppressionSources.add(source);
		return;
	}

	notificationSuppressionSources.delete(source);
	flushQueuedNotifications();
}

/** Queue agent-facing notifications while immersive fullscreen owns the screen. */
export function setTerminalFocus(active: boolean): void {
	setNotificationSuppressed("terminalImmersive", active);
}

/** Queue agent-facing notifications while the persistent Focus Mode setting is enabled. */
export function setFocusMode(active: boolean): void {
	setNotificationSuppressed("focusMode", active);
}

export function queueTerminalFocusToast(payload: TerminalFocusToastPayload): void {
	queuedTerminalNotifications.push({ kind: "toast", payload });
}

export function queueTerminalFocusAttention(payload: TerminalFocusAttentionPayload): void {
	queuedTerminalNotifications.push({ kind: "attention", payload });
}

function removeQueuedNotifications(matches: (queued: QueuedTerminalNotification) => boolean): void {
	for (let i = queuedTerminalNotifications.length - 1; i >= 0; i--) {
		if (matches(queuedTerminalNotifications[i])) queuedTerminalNotifications.splice(i, 1);
	}
}

/**
 * Drop a task's queued attention events (`dev3 attention --clear`), so a badge
 * cleared during Focus Mode does not reappear when the queue flushes.
 */
export function dropQueuedAttention(taskId: string): void {
	removeQueuedNotifications((queued) => queued.kind === "attention" && queued.payload.taskId === taskId);
}

/** Drop a task's queued attention events for one `reason` only: its cause went away, and other reasons stay. */
export function dropQueuedAttentionReason(taskId: string, reason: string): void {
	removeQueuedNotifications((queued) => queued.kind === "attention" && queued.payload.taskId === taskId && queued.payload.reason === reason);
}

/** Drop the agent-to-agent popups queued in this process when the user turns them off, so turning them on again replays none of them. */
export function dropQueuedAgentMessagePopups(): void {
	removeQueuedNotifications((queued) => queued.kind === "agentMessage");
}

export function pushCliToast(payload: TerminalFocusToastPayload): void {
	if (isProjectSilenced(payload.projectId)) return;
	if (isNotificationSuppressed()) {
		queueTerminalFocusToast(payload);
		return;
	}
	getPushMessage()?.("cliToast", payload);
}

/**
 * Announce that one task's agent typed a message into another task's agent.
 * Dropped (never queued) when EITHER task's project is sensitive on camera: the
 * toast names both sides, so silencing only the receiver would still show the
 * sender's seq and title. Also dropped when the user turned these popups off.
 */
export function pushAgentMessage(payload: AgentMessagePayload): void {
	if (isProjectSilenced(payload.projectId) || isProjectSilenced(payload.fromProjectId)) return;
	if (!agentMessageToastsEnabled()) return;
	if (isNotificationSuppressed()) {
		queuedTerminalNotifications.push({ kind: "agentMessage", payload });
		return;
	}
	getPushMessage()?.("agentMessage", payload);
}

/**
 * Announce a task closed with no approval dialog. Dropped when either the closed
 * task's or the closer's project is sensitive on camera (the toast names both),
 * queued while Focus Mode or immersive fullscreen holds notifications back.
 */
export function pushAgentClosedTask(payload: AgentClosedTaskPayload): void {
	const closerProjectId = payload.by.kind === "task" ? payload.by.projectId : null;
	if (isProjectSilenced(payload.projectId) || isProjectSilenced(closerProjectId)) return;
	if (isNotificationSuppressed()) {
		queuedTerminalNotifications.push({ kind: "agentClosedTask", payload });
		return;
	}
	getPushMessage()?.("agentClosedTask", payload);
}

/** Drop a task's queued questions badges once it left User questions, so a Focus Mode flush cannot raise a stale one. */
export function dropQueuedQuestionsAttention(taskId: string): void {
	removeQueuedNotifications((queued) => queued.kind === "attention" && queued.payload.kind === "questions" && queued.payload.taskId === taskId);
}

/** Drop any queued branch-merged notice or offer for a task that closed, was deleted, reset, or settled meanwhile. */
export function dropQueuedBranchMerged(taskId: string): void {
	removeQueuedNotifications((queued) => queued.kind === "branchMerged" && queued.payload.taskId === taskId);
}

/**
 * Announce that a task's branch merged (passive notice or completion offer).
 * Dropped (never queued) for a sensitive project on camera, and queued while
 * Focus Mode or immersive fullscreen holds notifications back (one entry per task).
 */
export function pushBranchMerged(payload: BranchMergedPayload): void {
	if (isProjectSilenced(payload.projectId)) return;
	if (isNotificationSuppressed()) {
		removeQueuedNotifications((queued) => queued.kind === "branchMerged" && queued.payload.taskId === payload.taskId);
		queuedTerminalNotifications.push({ kind: "branchMerged", payload });
		return;
	}
	getPushMessage()?.("branchMerged", payload);
}

export function pushCliAttention(payload: TerminalFocusAttentionPayload): void {
	if (isProjectSilenced(payload.projectId)) return;
	if (isNotificationSuppressed()) {
		queueTerminalFocusAttention(payload);
		return;
	}
	getPushMessage()?.("cliAttention", payload);
}

/** Queue or deliver a shared-image notification while an attention-suppressing mode is active. */
export function pushCliShowImage(payload: TerminalFocusImagePayload): void {
	if (isProjectSilenced(payload.projectId)) return;
	if (isNotificationSuppressed()) {
		queuedTerminalNotifications.push({ kind: "showImage", payload });
		return;
	}
	getPushMessage()?.("cliShowImage", payload);
}

/** Queue or deliver an artifact notification while an attention-suppressing mode is active. */
export function pushCliShowArtifact(payload: TerminalFocusArtifactPayload): void {
	if (isProjectSilenced(payload.projectId)) return;
	if (isNotificationSuppressed()) {
		queuedTerminalNotifications.push({ kind: "showArtifact", payload });
		return;
	}
	getPushMessage()?.("cliShowArtifact", payload);
}

/**
 * Mirror a native OS notification to remote/browser clients as a Web Notification
 * request. Fires alongside every `Utils.showNotification` call so that clients on
 * `dev3 remote` (where the native call is a no-op) still get notified. The push is
 * broadcast to all connected renderers; the desktop WKWebView ignores it (native
 * already fired) and only browsers act on it — see the renderer's `webNotification`
 * handler. No-op when no push transport is wired (e.g. unit tests, CLI process).
 */
function pushWebNotification(opts: {
	task: Task;
	body: string;
	projectName: string;
	level?: "info" | "success" | "error";
}): void {
	getPushMessage()?.("webNotification", {
		taskId: opts.task.id,
		projectId: opts.task.projectId,
		title: `#${opts.task.seq} ${getTaskTitle(opts.task)}`,
		body: opts.body,
		level: opts.level ?? "info",
		taskSeq: opts.task.seq,
		taskTitle: getTaskTitle(opts.task),
		projectName: opts.projectName,
	});
}

/** The app window's own words for a system notification, which no window can translate; null in English. */
let attentionWords: AttentionWords | null = null;

export function setAttentionWords({ words }: { words: AttentionWords | null }): void {
	attentionWords = words;
}

/**
 * Deliver a task notification to the OS. Prefers the native shim
 * (src/bun/native-notifications.ts), else Electrobun's fire-and-forget path.
 * Clicking it never navigates — see decisions/2026/10/06/notification-click-only-foregrounds.md.
 */
function deliverTaskNotification(
	task: Task,
	body: string,
	projectName?: string,
	bypassSuppression = false,
): void {
	// A sensitive project on camera is dropped, never queued: the point is that the
	// event leaves no trace on screen, now or after streamer mode goes off.
	if (isProjectSilenced(task.projectId)) return;
	// The notification seam of the own-harness filter: OS, web push, hooks and the log all sit below it.
	if (isHiddenHarnessTask(task)) return;
	if (isNotificationSuppressed() && !bypassSuppression) {
		queuedTerminalNotifications.push({ kind: "task", task, body, projectName });
		return;
	}

	const title = `#${task.seq} ${getTaskTitle(task)}`;
	// Nothing in an OS notification is a link: a quoted `<seq:N>` reads as its chip does.
	body = plainRefs(body);
	const shown = attentionWords ? sayAttention(body, attentionWords) : body;
	const nativePosted = postNativeTaskNotification({
		taskId: task.id,
		projectId: task.projectId,
		title,
		subtitle: projectName,
		body: shown,
		silent: true,
	});
	if (!nativePosted) {
		Utils.showNotification({
			title,
			body: shown,
			...(projectName ? { subtitle: projectName } : {}),
			silent: true,
		});
	}
	pushWebNotification({ task, body, projectName: projectName ?? "" });
	// A destination that survives having no listener. Sits after the silence and
	// suppression gates above, so a muted project is still respected.
	outboundNotify({
		taskId: task.id,
		projectId: task.projectId,
		title,
		body,
		level: "info",
		taskSeq: task.seq,
		taskTitle: getTaskTitle(task),
		projectName: projectName ?? "",
	});
}

export function notifyWatchedTaskStatusChange(task: Task, oldStatus: string, newStatus: string, projectName: string): void {
	if (!task.watched || oldStatus === newStatus) return;
	deliverTaskNotification(task, statusReason(oldStatus, newStatus), projectName);
}

/** Fire a native OS notification on behalf of `dev3 notify --desktop`. */
export function notifyFromCliDesktop(opts: { task: Task; body: string; projectName?: string }): void {
	deliverTaskNotification(opts.task, opts.body, opts.projectName);
}

/**
 * Fire a native OS notification for a watched task on a non-status event
 * (e.g. CI passed/failed, PR approved/changes-requested). No-op for unwatched
 * tasks.
 */
export function notifyWatchedTaskEvent(task: Task, body: string, projectName: string): void {
	if (!task.watched) return;
	deliverTaskNotification(task, body, projectName);
}

/** For tests only — resets the foreground flag, active context and suppression state. */
export function _resetWatchedNotificationState(): void {
	appForeground = false;
	activeContext = { projectId: null, taskId: null };
	notificationSuppressionSources.clear();
	queuedTerminalNotifications.length = 0;
	attentionWords = null;
}

/**
 * An agent changed a knowledge level. Dropped for a project that is sensitive on camera, because its reason quotes
 * that project's chat; the profile page still marks the change.
 */
export function pushUserProfileNotice(payload: UserProfileNotice): void {
	if (isProjectSilenced(payload.projectId)) return;
	if (isNotificationSuppressed()) {
		queuedTerminalNotifications.push({ kind: "userProfile", payload });
		return;
	}
	getPushMessage()?.("userProfileNotice", payload);
}
