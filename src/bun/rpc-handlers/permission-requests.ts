/** Permission cards in a dev3 chat. The answer arrives only here, from a signed-in window, never from the CLI. */
import { answerPermission, releasePermission, showNextPermission, viewPermissionCard } from "../permission-requests/service";
import type { PermissionDecision } from "../../shared/permission-requests";

type CardParams = { projectId: string; taskId: string; cardId: string };
type ItemParams = CardParams & { itemId: string };

const source = ({ projectId, taskId }: CardParams) => ({ projectId, taskId });

export const permissionRequestHandlers = {
	async getPermissionCard(params: CardParams) {
		return viewPermissionCard(source(params), params.cardId);
	},
	async answerPermission(params: ItemParams & { decision: PermissionDecision }) {
		return answerPermission(source(params), params.cardId, params.itemId, params.decision);
	},
	async releasePermission(params: ItemParams) {
		return releasePermission(source(params), params.cardId, params.itemId);
	},
	async showNextPermission(params: ItemParams) {
		return showNextPermission(source(params), params.cardId, params.itemId);
	},
};
