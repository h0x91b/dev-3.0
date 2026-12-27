import { type CoordinatorAutonomy, type CoordinatorAutonomyView, type DecisionKind, parseDecisionKinds } from "../../shared/coordinator-autonomy";
import * as data from "../data";
import { readAutonomy, saveAutonomy } from "../harness/autonomy-store";

async function named(autonomy: CoordinatorAutonomy): Promise<CoordinatorAutonomyView> {
	const projects = [...await data.loadProjects(), ...await data.loadVirtualProjects()];
	// A board that is gone is not listed; what is stored for it stays, in case it comes back.
	return { all: autonomy.all, boards: projects.flatMap(({ id, name }) => (autonomy.boards[id] ? [{ projectId: id, name, kinds: autonomy.boards[id] }] : [])) };
}

/** Called by the interface alone: no CLI command and no tool changes what the user allowed. */
export const coordinatorAutonomyHandlers = {
	getCoordinatorAutonomy: (): Promise<CoordinatorAutonomyView> => named(readAutonomy()),
	async setCoordinatorAutonomy(params: { projectId: string | null; kinds: DecisionKind[] | null }): Promise<CoordinatorAutonomyView> {
		const { projectId } = params;
		const kinds = params.kinds === null ? null : parseDecisionKinds(params.kinds);
		if ((projectId === null ? !kinds : typeof projectId !== "string" || !projectId) || (params.kinds !== null && !kinds)) throw new Error("Name the board, or null for all, and the kinds the coordinator decides");
		if (projectId !== null) await data.getProject(projectId);
		return named(await saveAutonomy(projectId, kinds));
	},
};
