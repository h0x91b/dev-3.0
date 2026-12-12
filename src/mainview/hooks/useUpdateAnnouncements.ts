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
