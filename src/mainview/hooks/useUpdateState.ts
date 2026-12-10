import { useEffect, useState } from "react";
import type { UpdateChangelog } from "../../shared/types";

export function useUpdateAnnouncements() {
	const [updateVersion, setUpdateVersion] = useState<string | null>(null);
	const [updateChangelog, setUpdateChangelog] = useState<UpdateChangelog | null>(null);
	// Bumped on every non-silent announcement so a repeat of the same version re-opens the prompt.
	const [updateAnnouncement, setUpdateAnnouncement] = useState(0);

	useEffect(() => {
		function onUpdateAvailable(e: Event) {
			const { version, changelog, silent } = (e as CustomEvent).detail as { version: string; changelog?: UpdateChangelog; silent?: boolean };
			setUpdateVersion(version);
			setUpdateChangelog(changelog ?? null);
			if (!silent) setUpdateAnnouncement((n) => n + 1);
		}
		window.addEventListener("rpc:updateAvailable", onUpdateAvailable);
		return () => window.removeEventListener("rpc:updateAvailable", onUpdateAvailable);
	}, []);

	return { updateVersion, updateChangelog, updateAnnouncement };
}

/** null status = idle; otherwise "checking" | "downloading" | "error". */
export function useUpdateDownloadProgress() {
	const [status, setStatus] = useState<string | null>(null);
	const [progress, setProgress] = useState<number | null>(null);

	useEffect(() => {
		function onDownloadProgress(e: Event) {
			const { status, progress } = (e as CustomEvent).detail;
			if (status === "complete" || status === "idle") {
				setStatus(null);
				setProgress(null);
				return;
			}
			setStatus(status);
			setProgress(status === "downloading" && typeof progress === "number" ? progress : null);
		}
		function onUpdateAvailable() {
			setStatus(null);
			setProgress(null);
		}
		window.addEventListener("rpc:updateDownloadProgress", onDownloadProgress);
		window.addEventListener("rpc:updateAvailable", onUpdateAvailable);
		return () => {
			window.removeEventListener("rpc:updateDownloadProgress", onDownloadProgress);
			window.removeEventListener("rpc:updateAvailable", onUpdateAvailable);
		};
	}, []);

	return { status, progress };
}
