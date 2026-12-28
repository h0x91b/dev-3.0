import { MESH_USER_ACTIONS, type MeshUserAction, type MeshView } from "../../shared/mesh";
import { meshService } from "../mesh-service";

async function getMesh(_params: Record<string, never>): Promise<MeshView | null> {
	return meshService.view();
}

/** The person's own click. The CLI socket has its own door with its own checks, or an agent could speak as the person. */
async function meshAct({ action, value = "", deviceId = "" }: { action: MeshUserAction; value?: string; deviceId?: string }): Promise<{ result: string | null }> {
	if (!MESH_USER_ACTIONS.includes(action)) throw new Error("Unknown mesh action");
	return { result: await meshService.act(action, value, deviceId) };
}

async function meshPing({ deviceId }: { deviceId: string }): Promise<{ latencyMs: number | null }> {
	return { latencyMs: await meshService.ping(deviceId) };
}

export const meshHandlers = { getMesh, meshAct, meshPing };
