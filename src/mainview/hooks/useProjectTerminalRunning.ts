import { useEffect, useState } from "react";
import { api } from "../rpc";

/**
 * True while the project's Repo shell still runs in tmux. Re-reads when `refreshKey`
 * changes (the header passes the route screen), on window focus, and when the shell dies.
 */
export function useProjectTerminalRunning(projectId: string | null, refreshKey: string): boolean {
	const [running, setRunning] = useState(false);

	useEffect(() => {
		if (!projectId) {
			setRunning(false);
			return;
		}
		let cancelled = false;
		const read = () => {
			api.request.getProjectTerminalState({ projectId })
				.then((state) => { if (!cancelled) setRunning(state.running); })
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
