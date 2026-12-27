/** Inline task buttons in a dev3 chat. The click arrives only here, from a signed-in window, never from the CLI. */
import { cancelOffer, putAwayOffer, sendOffer, viewOffer } from "../message-offers/service";

type OfferParams = { projectId: string; taskId: string; offerId: string };

export const messageOfferHandlers = {
	async getMessageOffer(params: OfferParams) {
		return viewOffer({ projectId: params.projectId, taskId: params.taskId }, params.offerId);
	},
	async sendMessageOffer(params: OfferParams) {
		return sendOffer({ projectId: params.projectId, taskId: params.taskId }, params.offerId);
	},
	async cancelMessageOffer(params: OfferParams) {
		return cancelOffer({ projectId: params.projectId, taskId: params.taskId }, params.offerId);
	},
	async putAwayMessageOffer(params: OfferParams): Promise<void> {
		await putAwayOffer({ projectId: params.projectId, taskId: params.taskId }, params.offerId);
	},
};
