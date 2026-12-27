import { useCallback, useEffect, useState } from "react";
import type { FirstStart } from "../../../shared/first-start";
import { isBuiltinOpsProject, type Project } from "../../../shared/types";
import { api } from "../../rpc";

/** `undefined` while it is not known, so the dashboard never flashes first. Once shown, only the user leaves it: a failed start may already have added the folder. */
export function useFirstStart(projects: readonly Project[]) {
	const possible = !projects.some((project) => !project.deleted && !isBuiltinOpsProject(project));
	const [state, setState] = useState<FirstStart | null | undefined>(undefined);
	const read = useCallback(() => api.request.getFirstStart().then(
		(next) => setState((now) => (now?.needed ? { ...now, ai: next.needed ? next.ai : now.ai } : next)),
		() => setState((now) => now ?? null),
	), []);
	useEffect(() => {
		if (!possible) return;
		void read();
		// The sign-in may happen outside dev3, in a terminal or a browser.
		window.addEventListener("focus", read);
		window.addEventListener("rpc:harnessAccountsChanged", read);
		return () => {
			window.removeEventListener("focus", read);
			window.removeEventListener("rpc:harnessAccountsChanged", read);
		};
	}, [possible, read]);
	const setSkipped = useCallback((skipped: boolean) => {
		setState((now) => ({ ai: now?.ai ?? null, needed: !skipped, skipped }));
		void api.request.setFirstStartSkipped({ skipped }).catch(() => {});
	}, []);
	return { pending: possible && state === undefined, shown: possible && state?.needed ? state : null, skipped: possible && !!state?.skipped, setSkipped, read };
}
