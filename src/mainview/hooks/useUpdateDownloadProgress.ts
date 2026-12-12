import { useSyncExternalStore } from "react";

type DownloadProgressSnapshot = { status: string | null; progress: number | null };

const IDLE_DOWNLOAD_PROGRESS: DownloadProgressSnapshot = { status: null, progress: null };
let downloadProgressSnapshot = IDLE_DOWNLOAD_PROGRESS;
let downloadListenersAttached = false;
const downloadProgressSubscribers = new Set<() => void>();

function setDownloadProgress(next: DownloadProgressSnapshot) {
	downloadProgressSnapshot = next;
	downloadProgressSubscribers.forEach((notify) => notify());
}

function attachDownloadProgressListeners() {
	if (downloadListenersAttached) return;
	downloadListenersAttached = true;
	window.addEventListener("rpc:updateDownloadProgress", (e) => {
		const { status, progress } = (e as CustomEvent).detail;
		if (status === "complete" || status === "idle") {
			setDownloadProgress(IDLE_DOWNLOAD_PROGRESS);
			return;
		}
		setDownloadProgress({
			status,
			progress: status === "downloading" && typeof progress === "number" ? progress : null,
		});
	});
	window.addEventListener("rpc:updateAvailable", () => setDownloadProgress(IDLE_DOWNLOAD_PROGRESS));
}

function subscribeDownloadProgress(notify: () => void) {
	attachDownloadProgressListeners();
	downloadProgressSubscribers.add(notify);
	return () => { downloadProgressSubscribers.delete(notify); };
}

function getDownloadProgressSnapshot() {
	return downloadProgressSnapshot;
}

export function resetUpdateDownloadProgressForTests(): void {
	downloadProgressSnapshot = IDLE_DOWNLOAD_PROGRESS;
}

/** null status = idle; otherwise "checking" | "downloading" | "error". Survives remounts. */
export function useUpdateDownloadProgress() {
	return useSyncExternalStore(subscribeDownloadProgress, getDownloadProgressSnapshot);
}
