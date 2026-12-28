import { MESH_USER_ACTIONS, MESH_USER_ONLY_PREFIX, type MeshUserAction, type MeshView } from "../../shared/mesh";
import { meshService } from "../mesh-service";
import type { Handler } from "./shared";

/** The CLI reports both: a task it runs in, and whether a person sits at its terminal. */
const byPerson = (params: Record<string, unknown>): boolean => !params.sourceTaskId && params.terminal === true;

export const meshCommandHandlers: Record<string, Handler> = {
	/** Texts from other machines are left out for an agent: they must never reach its context. */
	"mesh.status": async (params): Promise<MeshView | null> => {
		const view = await meshService.view();
		return view && !byPerson(params) ? { ...view, messages: [] } : view;
	},

	"mesh.ping": async (params) => ({ latencyMs: await meshService.ping(String(params.deviceId ?? "")) }),

	"mesh.act": async (params) => {
		const action = params.action as MeshUserAction;
		if (!MESH_USER_ACTIONS.includes(action)) throw new Error("Unknown mesh action");
		if (!byPerson(params)) throw new Error(`${MESH_USER_ONLY_PREFIX}Only the user can do this, in a terminal outside any task or in the window behind the QR icon.`);
		return { result: await meshService.act(action, String(params.value ?? ""), String(params.deviceId ?? "")) };
	},
};
