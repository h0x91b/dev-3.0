import type { HarnessDelivery } from "../shared/harness-conversation";

/** Far more than can be in flight or lost at once; past it the oldest is forgotten and answers "unknown". */
const MAX_REMEMBERED = 200;
const deliveries = new Map<string, Promise<HarnessDelivery>>();

interface Send { taskId: string; sendId?: string }
const keyOf = ({ taskId, sendId }: Send) => `${taskId}\u0000${sendId}`;

/** Runs a send of the user's and remembers how it ended, so a view whose answer was lost can ask instead of sending again. */
export function trackDelivery<T>(send: Send, run: () => Promise<T>): Promise<T> {
	const running = run();
	if (typeof send.sendId !== "string") return running;
	deliveries.set(keyOf(send), running.then(
		(answer) => ({ status: "delivered" as const, answer }),
		(error) => ({ status: "refused" as const, error: String((error as Error)?.message ?? error) }),
	));
	if (deliveries.size > MAX_REMEMBERED) deliveries.delete(deliveries.keys().next().value!);
	return running;
}

/** Waits for a send still running. Unknown: it never came, or came before a restart of dev3. */
export async function deliveryOf(send: Send): Promise<HarnessDelivery> {
	return (await deliveries.get(keyOf(send))) ?? { status: "unknown" };
}
