import type { Dispatch } from "react";
import type { TFunction } from "../i18n";
import { api } from "../rpc";
import type { AppAction, Route } from "../state";
import { toast } from "../toast";
import { FIRST_TASK_TOUR_ID, startTour } from "../tour";
import { gitErrorText } from "./gitErrorText";

/** Creates dev3's own throwaway repo (or re-opens it), lands on its board and starts the guided tour. */
export async function openSandboxProject({ dispatch, navigate, t }: { dispatch: Dispatch<AppAction>; navigate: (route: Route) => void; t: TFunction }): Promise<void> {
	try {
		const result = await api.request.createSandboxProject();
		if (!result.ok) {
			toast.error(t("dashboard.firstRun.sandboxFailed", { error: gitErrorText(t, result.error) }));
			return;
		}
		dispatch({ type: "addProject", project: result.project });
		navigate({ screen: "project", projectId: result.project.id });
		startTour(FIRST_TASK_TOUR_ID);
	} catch (err) {
		toast.error(t("dashboard.firstRun.sandboxFailed", { error: gitErrorText(t, err) }));
	}
}
