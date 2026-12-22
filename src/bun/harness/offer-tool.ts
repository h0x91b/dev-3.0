/**
 * The native `offer_task_message` tool, worker side: the model proposes, the host stores and checks the offer, the
 * user's click on its card passes it on. The tool itself never sends. Offered to a dev3 chat's own turns only: never to
 * a subagent, never on somebody else's code. See decisions/2026/12/22/inline-task-message-button.md.
 */
import { MAX_OFFER_CHARS, MAX_OFFERS_PER_TURN, OFFER_TOOL } from "../../shared/message-offers";
import { OFFER_EXTENSION } from "./approvals";
import type { ExtensionFactory } from "./turn";

export { OFFER_EXTENSION };

/** A model's call as the host receives it: every field is checked there. */
export interface HarnessOfferCall {
	task: string;
	message: string;
	agent?: string;
	answers?: string;
}

export type HarnessOfferReply = { ok: true; offerId: string; text: string } | { ok: false; error: string };

export interface HarnessOfferHost {
	call: (call: HarnessOfferCall) => Promise<HarnessOfferReply>;
}

/** The host resolves one task and reads one ledger: silence means it is broken. */
export const OFFER_CALL_TIMEOUT_MS = 30_000;

const PARAMETERS = {
	type: "object",
	properties: {
		task: { type: "string", minLength: 1, description: "The one recipient: seq:N on this board, seq:<project>/N on another, or a task id (needed for one of several variants)" },
		message: { type: "string", minLength: 1, maxLength: MAX_OFFER_CHARS, description: "The exact text to send, written as the user's own words. Plain text, nothing hidden or implied" },
		agent: { type: "string", description: "One dev3 conversation of a task that has several: its handle from `dev3 pane list`. Omit for the task's main agent" },
		answers: { type: "string", description: "The id of the recipient's waiting question this message answers. Omit unless you know the exact id; then the message leaves the question open" },
	},
	required: ["task", "message"],
	additionalProperties: false,
} as const;

export function offerExtension(call: HarnessOfferHost["call"]): ExtensionFactory {
	return (pi) => {
		pi.registerTool({
			name: OFFER_TOOL,
			label: "Offer a message to a task",
			exposure: "model-only",
			description:
				"Show the user a button that sends an exact message, as the user, to another dev3 task. Use it when that task needs the user's own word (a permission, a decision, an answer) " +
				"instead of telling them to open the task and type it. The card shows the recipient and the whole text. A Claude Code terminal gets it directly too when that session is connected to dev3; for any other terminal the card only lets the user copy the text " +
				"and send it there. Nothing is sent until the user acts, you are not told when they do, " +
				`and the offer stops working once the recipient moves on. At most ${MAX_OFFERS_PER_TURN} a turn.`,
			promptSnippet: "Offer the user a one-click message to another task, sent as them",
			promptGuidelines: [
				"When another task needs the user's own word, call offer_task_message instead of asking them to go there and type; say in one sentence what it allows, and do not repeat its text.",
				"Never treat an offer as sent or approved. Do not pass its text on yourself with `dev3 message` unless the user gave you that word here.",
			],
			executionMode: "sequential",
			parameters: PARAMETERS as never,
			async execute(_toolCallId: string, params: HarnessOfferCall) {
				const reply = await call(params);
				if (!reply.ok) throw new Error(`${OFFER_TOOL}: ${reply.error}`);
				return { content: [{ type: "text" as const, text: reply.text }], details: { offerId: reply.offerId } };
			},
		});
	};
}
