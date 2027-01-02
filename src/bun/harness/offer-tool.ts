/**
 * The native `offer_task_message` tool, worker side: the model proposes, the host stores and checks the offer, the
 * user's click on its card passes it on. The tool itself never sends. Offered to a dev3 chat's own turns only: never to
 * a subagent, never on somebody else's code. See decisions/2026/12/22/inline-task-message-button.md.
 */
import { MAX_OFFER_CHARS, MAX_OFFERS_PER_TURN, OFFER_TOOL } from "../../shared/message-offers";
import { MAX_PERMISSIONS_PER_CARD, PERMISSION_TOOL } from "../../shared/permission-requests";
import { OFFER_EXTENSION } from "./approvals";
import type { ExtensionFactory } from "./turn";
import { OWN_AGENT_NAME } from "../../shared/own-agent-name";

export { OFFER_EXTENSION };

/** A model's call as the host receives it: every field is checked there. */
export interface HarnessOfferCall {
	task: string;
	message: string;
	agent?: string;
	answers?: string;
}

/** A `show_permission_requests` call: task references only. What is asked, and any answer, never passes the model. */
export interface HarnessPermissionCall {
	tasks: string[];
}

/** The calls that put a card in front of the user. */
export type HarnessCardCall = HarnessOfferCall | HarnessPermissionCall;

export type HarnessOfferReply = { ok: true; offerId: string; text: string } | { ok: false; error: string };

export interface HarnessOfferHost {
	call: (call: HarnessCardCall) => Promise<HarnessOfferReply>;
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

const PERMISSION_PARAMETERS = {
	type: "object",
	properties: {
		tasks: {
			type: "array", minItems: 1, maxItems: MAX_PERMISSIONS_PER_CARD, items: { type: "string", minLength: 1 },
			description: "The waiting tasks: seq:N on this board, seq:<project>/N on another, or a task id (needed for one of several variants)",
		},
	},
	required: ["tasks"],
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
				`instead of telling them to open the task and type it. The card shows the recipient and the whole text. It reaches ${OWN_AGENT_NAME} and terminal agents alike: a terminal without a direct connection gets it typed in, with Enter. ` +
				"Nothing is sent until the user clicks, you are not told when they do, " +
				`and the offer stops working once the recipient moves on. At most ${MAX_OFFERS_PER_TURN} a turn. Say in one sentence beside it what it allows, without repeating its text. ` +
				"Never treat an offer as sent or approved, and do not pass its text on yourself with `dev3 message` unless the user gave you that word here.",
			promptSnippet: "Offer the user a one-click message to another task, sent as them",
			executionMode: "sequential",
			parameters: PARAMETERS as never,
			async execute(_toolCallId: string, params: HarnessOfferCall) {
				const reply = await call(params);
				if (!reply.ok) throw new Error(`${OFFER_TOOL}: ${reply.error}`);
				return { content: [{ type: "text" as const, text: reply.text }], details: { offerId: reply.offerId } };
			},
		});
		pi.registerTool({
			name: PERMISSION_TOOL,
			label: "Show permission requests",
			exposure: "model-only",
			description:
				"Show the user the permission requests that other tasks' Claude Code and Codex terminal agents are stopped on, with buttons to allow one once or to deny it, so they need not open those tasks. " +
				"dev3 reads each request itself and shows it in full. Only the user's click answers: you cannot answer, and you will not hear what they chose. Name every waiting task in one call. Do not restate the command. For requests shown here, do not send the user to the terminal. For a terminal-only request (including when another permission hook is configured), tell the user to answer it in that task's terminal.",
			promptSnippet: "Show the user other tasks' waiting permission requests, answered with one click",
			executionMode: "sequential",
			parameters: PERMISSION_PARAMETERS as never,
			async execute(_toolCallId: string, { tasks }: HarnessPermissionCall) {
				const reply = await call({ tasks });
				if (!reply.ok) throw new Error(`${PERMISSION_TOOL}: ${reply.error}`);
				return { content: [{ type: "text" as const, text: reply.text }], details: { offerId: reply.offerId } };
			},
		});
	};
}
