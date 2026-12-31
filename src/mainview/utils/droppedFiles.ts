import { quotePosix, quoteTerminalPaths, type PathShell } from "../../shared/terminal-paths";
import { MAX_UPLOAD_BYTES } from "../../shared/uploads";
import type { TFunction } from "../i18n";
import { api } from "../rpc";
import { toast } from "../toast";
import { uploadDroppedFile } from "./uploadDroppedFile";
import { isRemote } from "./platform";

export function terminalPaths(paths: string[], shell: PathShell, t: TFunction, taskId?: string): string[] {
	if (!paths.length) return [];
	const quoted = quoteTerminalPaths(paths, shell);
	if (!quoted) toast.error(t("fileDrop.unsafePath"), { taskId });
	return quoted ?? [];
}

/**
 * For a file over the upload limit, its original host path, quoted, or null.
 * Desktop only: a browser viewer's file is on its own device. The host proves the
 * path against the macOS drag pasteboard (drag-file-paths.ts) and is null elsewhere.
 */
export async function oversizedDropPath(file: File): Promise<string | null> {
	if (file.size <= MAX_UPLOAD_BYTES || isRemote()) return null;
	try {
		const path = await api.request.resolveDroppedFilePath({ name: file.name, size: file.size, lastModified: file.lastModified });
		return path ? quotePosix(path) : null;
	} catch (err) {
		console.error("[droppedFiles] resolving the oversized drop path failed:", err);
		return null;
	}
}

/** `uploaded` is the raw path of the copy in the project; `host`, for a file over the limit, is already quoted. */
export type DroppedFile = { kind: "uploaded" | "host"; path: string } | { kind: "empty" | "failed" };

/** Uploads one file into the project; a failure is toasted here. A dropped file over the limit keeps its host path. */
export async function uploadOrHostPath(projectId: string, file: File, dropped: boolean, t: TFunction, taskId?: string): Promise<DroppedFile> {
	try {
		const path = await uploadDroppedFile(projectId, file);
		return path ? { kind: "uploaded", path } : { kind: "empty" };
	} catch (err) {
		console.error(`[droppedFiles] file upload failed for "${file.name}":`, err);
		const hostPath = dropped ? await oversizedDropPath(file) : null;
		toast.error(hostPath
			? t("fileDrop.tooLargePathInserted", { name: file.name })
			: t("fileDrop.uploadFailed", { error: String(err instanceof Error ? err.message : err) }), { taskId });
		return hostPath ? { kind: "host", path: hostPath } : { kind: "failed" };
	}
}
