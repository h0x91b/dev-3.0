import type { UnsentEntry, UnsentSend } from "../shared/unsent-text";
import { createLogger } from "./logger";
import { DEV3_HOME } from "./paths";
import { getPushMessage } from "./rpc-handlers/shared";
import { UnsentTextStore } from "./unsent-text";

const log = createLogger("unsent-text");

let store: UnsentTextStore | null = null;
/** A folder of its own: an older dev3 never looks at it. */
export function unsentTextStore(): UnsentTextStore {
	return (store ??= new UnsentTextStore(`${DEV3_HOME}/unsent-text`));
}

/** Before this process ends: text still on its way to the disk is written on the spot. */
export function flushUnsentTextNow(): void {
	store?.flushSync();
}

/** Every window hears of a change, its author included, which only takes the revision. */
export function pushUnsentText(entry: Pick<UnsentEntry, "key" | "rev" | "value">, by: string): void {
	getPushMessage()?.("unsentTextChanged", { ...entry, by });
}

type Outgoing = { draft?: UnsentSend; taskId: string; images?: readonly { data: string }[]; pastes?: readonly string[] };

/** Runs a send; the moment dev3 has the message, its words leave the disk. A failure to do so never fails the send. */
export async function takingUnsentText<T>(send: Outgoing, run: () => Promise<T>): Promise<T> {
	const answer = await run();
	const { draft, taskId } = send;
	if (!draft || typeof draft.key !== "string" || typeof draft.text !== "string" || !draft.key.startsWith(`${taskId}/`)) return answer;
	try {
		const entry = unsentTextStore().take({ ...draft, images: send.images, pastes: send.pastes });
		if (entry) pushUnsentText(entry, String(draft.by));
	} catch (error) {
		log.warn("Could not remove a sent message from the unsent text", { taskId: taskId.slice(0, 8), error: String((error as { code?: string })?.code ?? "failed") });
	}
	return answer;
}

/** The task closed or is gone: nothing typed in it stays. */
export function forgetUnsentText(taskId: string): void {
	try {
		if (unsentTextStore().forget(taskId)) getPushMessage()?.("unsentTextForgotten", { owner: taskId });
	} catch (error) {
		log.warn("Could not remove a closed task's unsent text", { taskId: taskId.slice(0, 8), error: String((error as { code?: string })?.code ?? "failed") });
	}
}
