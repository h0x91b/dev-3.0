import { useEffect, useState } from "react";
import { api } from "../rpc";

/**
 * True while the project's Repo shell still runs in tmux. Re-reads on project change, when
 * `refreshKey` changes (the header passes the screen), on window focus, and on shell death.
 * A null `projectId` (no project, or the Repo button is not rendered) reads nothing.
 */
export function useProjectTerminalRunning(projectId: string | null, refreshKey: string): boolean {
	const [running, setRunning] = useState(false);

	// Reset only on a project change, so the dot does not blink off on each screen change.
	useEffect(() => {
		setRunning(false);
	}, [projectId]);

	useEffect(() => {
		if (!projectId) return;
		let cancelled = false;
		const read = () => {
			api.request.isProjectTerminalRunning({ projectId })
				.then((value) => { if (!cancelled) setRunning(value); })
				.catch((err) => console.warn("[useProjectTerminalRunning] state read failed", { projectId: projectId.slice(0, 8), err }));
		};
		const onDied = (e: Event) => {
			if ((e as CustomEvent).detail?.projectId === projectId) setRunning(false);
		};
		read();
		window.addEventListener("focus", read);
		window.addEventListener("rpc:projectPtyDied", onDied);
		return () => {
			cancelled = true;
			window.removeEventListener("focus", read);
			window.removeEventListener("rpc:projectPtyDied", onDied);
		};
	}, [projectId, refreshKey]);

	return running;
}
