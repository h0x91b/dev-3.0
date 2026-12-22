import type { TFunction } from "./i18n";
import { api, isElectrobun } from "./rpc";
import { toast } from "./toast";
import { fileUriToLocalPath, safeDeepLinkUri, safeFileUri } from "./terminal-osc8-links";
import { parseDeepLink } from "../shared/deep-link";
import { parseRefUri } from "../shared/task-refs";
import { gitHubRefUrl, parseGitHubRef } from "../shared/github-refs";
import { parsePathRefUri, pathRefUri } from "../shared/path-refs";
import { resolveTextPath } from "./text-path-links";
import { activateTaskPrRef } from "./task-ref-open";
import type { ResolvedTerminalPath, TerminalPathOpenMode } from "../shared/types";

/** App.tsx hosts the FilePreviewModal and listens for this event. */
export const OPEN_FILE_PREVIEW_EVENT = "dev3:openFilePreview";

export interface OpenFilePreviewDetail {
	path: string;
	/** 1-based line to scroll to and highlight, from a :line[:col] suffix. */
	line?: number;
	/** Owning task, so the preview's toasts can name where they came from. */
	taskId?: string;
	/** "opener": on close the keyboard stays with the opener that remains on screen, not the task terminal. */
	returnFocus?: "opener";
	/** A line under the file name saying what the opener is showing (e.g. the file as it is on disk now). */
	note?: string;
}

export function openFilePreview(path: string, line?: number, taskId?: string, returnFocus?: OpenFilePreviewDetail["returnFocus"], note?: string): void {
	window.dispatchEvent(
		new CustomEvent<OpenFilePreviewDetail>(OPEN_FILE_PREVIEW_EVENT, { detail: { path, line, taskId, returnFocus, ...(note ? { note } : {}) } }),
	);
}

/**
 * Open a Cmd/Ctrl+Clicked terminal path per the global setting. Browser mode
 * always previews in-app: `Utils.openPath` would open the file on the HOST
 * machine, invisible to a remote user.
 */
export async function activateTerminalPath(resolved: ResolvedTerminalPath, t: TFunction, line?: number, taskId?: string): Promise<void> {
	let mode: TerminalPathOpenMode = "preview";
	if (isElectrobun) {
		try {
			mode = (await api.request.getGlobalSettings()).terminalPathOpenMode ?? "preview";
		} catch {
			// unreachable settings → preview is the safe default
		}
	}
	try {
		if (resolved.kind === "directory") {
			if (!isElectrobun) {
				toast.info(t("terminal.pathLinkFolderBrowser"), { taskId, source: "terminal" });
				return;
			}
			await api.request.openTerminalPath({
				path: resolved.path,
				mode: mode === "reveal" ? "reveal" : "system",
			});
			return;
		}
		if (mode === "preview") {
			openFilePreview(resolved.path, line, taskId);
		} else {
			await api.request.openTerminalPath({ path: resolved.path, mode });
		}
	} catch (err) {
		toast.error(t("terminal.pathLinkOpenFailed", { error: String(err) }), { taskId, source: "terminal" });
	}
}

/**
 * Open a `dev3://…` deep link printed in terminal output. The ids are resolved
 * against the boards first (a task lives in whichever project holds it, so this
 * crosses projects by itself), then the same in-app navigation a clicked link
 * from the OS takes. It deliberately does NOT go out to the OS handler: that
 * exists on macOS only, and bouncing through it would re-launch the app from a
 * window that is already open.
 */
export async function activateDeepLinkUri(uri: string, ctx: Osc8ActivateContext): Promise<void> {
	const { t, taskId } = ctx;
	const githubRef = parseGitHubRef(uri);
	if (githubRef) {
		window.open(gitHubRefUrl(githubRef), "_blank", "noopener,noreferrer");
		return;
	}
	// `<seq:N>` / `<pr:N>` share the provider; a bare one resolves on this task's project.
	if (parseRefUri(uri)) {
		await activateTaskPrRef(uri, { t, taskId, contextProjectId: ctx.projectId });
		return;
	}
	const pathRef = parsePathRefUri(uri);
	if (pathRef) {
		const { line, ...file } = pathRef;
		const resolved = await resolveTextPath(pathRefUri(file), ctx.projectId, taskId);
		if (resolved) await activateTerminalPath(resolved, t, line, taskId);
		else toast.error(t("terminal.pathRefNotFound", { uri }), { taskId, source: "terminal" });
		return;
	}
	if (!parseDeepLink(uri)) {
		toast.error(t("terminal.deepLinkBad", { uri }), { taskId, source: "terminal" });
		return;
	}
	try {
		const nav = await api.request.resolveDeepLinkNav({ url: uri });
		if (!nav) {
			toast.error(t("terminal.deepLinkNotFound", { uri }), { taskId, source: "terminal" });
			return;
		}
		window.dispatchEvent(new CustomEvent("rpc:openDeepLink", { detail: nav }));
	} catch (err) {
		toast.error(t("terminal.pathLinkOpenFailed", { error: String(err) }), { taskId, source: "terminal" });
	}
}

export interface Osc8ActivateContext {
	t: TFunction;
	taskId?: string;
	projectId?: string;
}

/**
 * Activate an OSC 8 hyperlink. Agents wrap printed file paths in `file://`
 * links (Claude Code does since FORCE_HYPERLINK=1); those open like a
 * Cmd+Clicked plain path, through the same resolve + allowed-roots gate on the
 * backend. Anything else is an external URL.
 *
 * A `file:` URI that cannot be turned into a path never reaches `window.open`:
 * it would be the dead click this whole flow exists to remove, and the desktop
 * new-window intercept forwards nothing but http(s) anyway.
 */
export async function activateOsc8Uri(uri: string, ctx: Osc8ActivateContext): Promise<void> {
	const { t, taskId, projectId } = ctx;
	// A dev3 deep link is in-app navigation, not an external open — the OSC 8
	// target and the plain-text link take the same path from here. A markdown
	// autolink of `<seq:N>` reaches us as the OSC 8 target `seq:N`.
	if (safeDeepLinkUri(uri) || parseRefUri(uri)) {
		await activateDeepLinkUri(uri, ctx);
		return;
	}
	const file = fileUriToLocalPath(uri);
	if (!file) {
		if (safeFileUri(uri)) {
			toast.error(t("terminal.fileLinkUnreadable", { uri }), { taskId, source: "terminal" });
			return;
		}
		window.open(uri, "_blank", "noopener,noreferrer");
		return;
	}
	try {
		const { resolved } = await api.request.resolveTerminalPaths({ taskId, projectId, paths: [file.path] });
		const target = resolved[file.path];
		if (!target) {
			toast.error(t("terminal.fileLinkNotFound", { path: file.path }), { taskId, source: "terminal" });
			return;
		}
		await activateTerminalPath(target, t, file.line, taskId);
	} catch (err) {
		toast.error(t("terminal.pathLinkOpenFailed", { error: String(err) }), { taskId, source: "terminal" });
	}
}
