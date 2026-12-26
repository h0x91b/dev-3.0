import type { HarnessDelivery } from "../../shared/harness-conversation";
import { RPC_STATUS_EVENT } from "../diagnostics";
import { api, getRpcConnectionState } from "../rpc";
import { AnswerLostError } from "../rpc-answer-lost";
import { randomUUID } from "../uuid";

/** Nobody can say whether the send arrived: it may already be in the conversation. */
export class DeliveryUnknownError extends Error {}

/** When dev3 is asked what became of a send, and how long each answer is waited for: Send is held meanwhile. */
const ASK_AFTER_MS = [0, 1_000, 4_000];
const ASK_TIMEOUT_MS = 20_000;

/** Waits `ms`, then for the connection to come back (up to five minutes): a retry into a dead socket only fails again. */
export function reconnectPause(ms: number): Promise<void> {
	return new Promise((resolve) => {
		setTimeout(() => {
			if (getRpcConnectionState() === "connected") return resolve();
			const done = () => {
				clearTimeout(timer);
				window.removeEventListener(RPC_STATUS_EVENT, onStatus);
				resolve();
			};
			const onStatus = (event: Event) => (event as CustomEvent<{ state: string }>).detail?.state === "connected" && done();
			const timer = setTimeout(done, 5 * 60_000);
			window.addEventListener(RPC_STATUS_EVENT, onStatus);
		}, ms);
	});
}

async function askDelivery(ids: { projectId: string; taskId: string; sendId: string }): Promise<HarnessDelivery> {
	for (const ms of ASK_AFTER_MS) {
		await reconnectPause(ms);
		if (getRpcConnectionState() !== "connected") break;
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			return await Promise.race([
				api.request.getHarnessDelivery(ids),
				new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new AnswerLostError("No answer")), ASK_TIMEOUT_MS))),
			]);
		} catch (err) {
			if (!(err instanceof AnswerLostError)) break;
		} finally {
			clearTimeout(timer);
		}
	}
	return { status: "unknown" };
}

/**
 * Sends once. When the connection loses the answer, dev3 is asked what became of that send (`onLost` runs first);
 * the message itself never goes again. Rejects as a refused send does, or with DeliveryUnknownError.
 */
export async function sendOnce<T>(ids: { projectId: string; taskId: string }, request: (sendId: string) => Promise<T>, onLost?: () => void): Promise<T> {
	const sendId = randomUUID();
	try {
		return await request(sendId);
	} catch (err) {
		if (!(err instanceof AnswerLostError)) throw err;
		onLost?.();
		const delivery = await askDelivery({ projectId: ids.projectId, taskId: ids.taskId, sendId });
		if (delivery.status === "delivered") return delivery.answer as T;
		throw delivery.status === "refused" ? new Error(delivery.error) : new DeliveryUnknownError(err.message);
	}
}
