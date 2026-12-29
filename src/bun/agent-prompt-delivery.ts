/**
 * The ONE backend-neutral entry point for typing a prompt into a task's agent.
 *
 * Everything that hands a task's agent some text goes through here: `dev3 message`
 * (immediate), scheduled-message delivery, the Create-PR / auto-merge / commit
 * hand-offs, and the rebase-conflict hand-off. Before this seam existed each of
 * them called the tmux helpers directly, so a task running on the native backend
 * had no pane to find and every send failed with "no live agent session" while the
 * agent was plainly alive (seq 1371).
 *
 * Rules, all load-bearing:
 *  - The task's persisted backend identity decides the path, and a task whose
 *    marker cannot be read throws instead of guessing (`taskTerminalBackendIdentity`).
 *  - A native task NEVER falls back to tmux. If its agent pane cannot be resolved
 *    or written to, the answer is the caller's honest "no live agent session" —
 *    not a tmux send that would type into nothing.
 *  - `hold` types NOTHING now: the whole message waits for the traffic into that pane
 *    to go quiet, so a burst of `dev3 message` sends becomes one agent turn and no
 *    peer's text lands in the middle of the user's own line. Only the message paths
 *    ask for it; button hand-offs type and submit at once.
 *  - …unless the pane they aim at shows a prompt (#2342). A digit typed into a menu
 *    picks a row and the Enter approves it, so a hand-off into such a pane is held
 *    behind the prompt like a message, and the user is told why nothing appeared.
 *  - A held message never follows focus. Task-addressed, it goes to the main
 *    agent; bound to one agent (`author`), to that agent only — checked again at
 *    release. Hand-offs keep the focus rule (`agent-message-target.ts`).
 *  - Four answers reach the caller, never fewer. `unconfirmed` is the native arm's
 *    everyday answer (its host cannot acknowledge input) and tmux's answer when a
 *    send stopped mid-program, so nothing may report it as either success or
 *    failure; `held` means dev3 has it and has typed none of it — see
 *    `src/shared/agent-prompt-delivery.ts`.
 */

import type { HarnessInboxOrigin } from "../shared/harness-conversation";
import { HarnessInboxFullError } from "./harness/inbox";
import type { ScheduledMessageAuthor, ScheduledMessageTarget, Task } from "../shared/types";
import {
	AGENT_PROMPT_HELD_BEHIND_PROMPT,
	AGENT_PROMPT_HARNESS_FULL,
	AGENT_PROMPT_QUEUED_FOR_HARNESS,
	type AgentPromptDelivery,
	agentPromptDeliveryFromPaneInput,
	agentPromptHeld,
} from "../shared/agent-prompt-delivery";
import { holdMessageForPane, resolveHandoffPane, sendPromptToAgentPane, sendPromptToPane } from "./agent-prompt";
import { type HeldMessageTarget, addressedAgentRefusal, resolveMainAgentTarget } from "./agent-message-target";
import { resolveNativeAgentPane, sendPromptToNativeAgentPane, sendPromptToNativePane } from "./agent-prompt-native";
import { agentPromptLedger } from "./agent-prompt-ledger";
import { hasChat, routesToHarness, targetChatId } from "./harness-sender";
import { createLogger } from "./logger";
import { taskTerminalBackendIdentity } from "./task-terminal-backend";
import { refreshClaudeHooksForTask } from "./agent-hooks-refresh";
import { noteDev3TypedPrompt, retractDev3TypedPrompt } from "./agent-typed-prompt-claims";
import { type HeldMessageFate, type HookDeliverable, agentMessageAlreadyHeld, agentMessageHoldKey, hasStrandedAgentMessage } from "./agent-message-hold";

const log = createLogger("agent-prompt-delivery");

/**
 * Text appended once at the end of the agent's turn, after every message in the
 * burst and before its Enter. Async and called at typing time, never at queue
 * time, so a trailer describing live state is built from live state; returning
 * "" adds nothing at all.
 */
export interface AgentPromptEpilogue {
	/** `budgetBytes`: what one read still holds after the messages; absent when the delivery has no such limit. */
	(budgetBytes?: number): Promise<string>;
	/** A trailer it built never reached the agent: whatever it remembered about the delivery is void. */
	lost?: () => void;
}

/**
 * Append the trailer to a prompt that is typed in one piece. A trailer that
 * throws costs the trailer, never the message it was riding on.
 */
export async function withEpilogue(prompt: string, epilogue?: AgentPromptEpilogue): Promise<string> {
	if (!epilogue) return prompt;
	try {
		const trailer = await epilogue();
		return trailer ? `${prompt}\n\n${trailer}` : prompt;
	} catch {
		return prompt;
	}
}

/**
 * Type `prompt` into `task`'s agent (or into one concrete pane) and submit it,
 * reporting which of the three answers the backend could actually give.
 */
/**
 * A caller's own condition for a held message, re-asked at release (e.g. the Task Watch
 * wake: the parent still opted in and still reachable). `onRefused` hears every refusal,
 * the bound agent's included, so the caller can undo its own record of the send. A native
 * pane another dev3 process owns cannot run it at release, so such a message is refused there.
 */
export interface AgentPromptReleaseCheck {
	verify?: () => Promise<string | null>;
	onRefused?: (why: string) => void;
}

export function composeReleaseVerify(
	bound: (() => Promise<string | null>) | undefined,
	check: AgentPromptReleaseCheck | undefined,
): (() => Promise<string | null>) | undefined {
	if (!check) return bound;
	return async () => {
		let why: string | null;
		try {
			why = (bound ? await bound() : null) ?? (check.verify ? await check.verify() : null);
		} catch (err) {
			why = `the release check failed (${String(err)})`;
		}
		if (why !== null) check.onRefused?.(why);
		return why;
	};
}

export async function deliverAgentPrompt(
	task: Task,
	prompt: string,
	target: ScheduledMessageTarget = { kind: "agent" },
	opts: {
		hold?: boolean;
		epilogue?: AgentPromptEpilogue;
		author?: ScheduledMessageAuthor | null;
		/** Lets the agent's tool hook take a held message instead of the pane (tmux only). */
		hook?: Pick<HookDeliverable, "text" | "delivered" | "notice">;
		/** Explicit user origin or the other agent's recorded message. */
		harnessOrigin?: HarnessInboxOrigin;
		/**
		 * The caller's {@link routesToHarness} verdict, which it sized `prompt` for: a body left whole for a
		 * conversation must never be typed into a terminal instead. Asked here when absent.
		 */
		harness?: boolean;
		/** Asked again when a held message is released, after the bound-agent check; a refusal drops it. */
		releaseCheck?: AgentPromptReleaseCheck;
		/** What becomes of a message held for a terminal. */
		fate?: HeldMessageFate;
		/** The message's own id: a conversation files it once, however often its delivery is repeated. */
		messageId?: string;
		/** dev3 wrote the text; the user only sent it. Only a conversation records it. */
		composed?: true;
		/** Only a conversation reads it: the text waits in its inbox for the end of a running turn. */
		afterTurn?: { about?: string };
	} = {},
): Promise<AgentPromptDelivery> {
	const chatId = targetChatId(task, target);
	if (opts.harness ?? routesToHarness(task, target)) return deliverHarnessPrompt(task, prompt, target, opts.epilogue, opts.harnessOrigin, chatId, opts.messageId, opts.composed, opts.afterTurn);
	// The prompt about to land will fire UserPromptSubmit, so the hooks have to be
	// in place before it is typed, not after. A no-op unless something rewrote the
	// settings file behind us. Done at hold time too: a held message may land many
	// seconds later, but nothing else runs on its behalf in between.
	await refreshClaudeHooksForTask(task);

	// That same UserPromptSubmit is indistinguishable from the user typing, so
	// leave the receipt BEFORE the text can be submitted: this is the one seam
	// every dev3-caused prompt passes through, which is what makes the receipts a
	// complete set rather than a list of the paths someone remembered.
	noteDev3TypedPrompt(task.id, prompt);

	const native = taskTerminalBackendIdentity(task) === "native";
	if (opts.hold) {
		const bound = await heldMessagePane(task, target, opts.author ?? null);
		if (!bound.ok) return { status: "not-delivered", reason: "pane-absent", detail: bound.detail, paneId: "" };
		const author = bound.author;
		const verify = composeReleaseVerify(author ? () => addressedAgentRefusal(task, author, bound.paneId) : undefined, opts.releaseCheck);
		if (!native) return holdMessageForPane(task, bound.paneId, prompt, opts.epilogue, verify, hookOffer(task, prompt, opts), ...(opts.fate ? [opts.fate] : []));
		// The native arm folds the trailer in NOW rather than at release time, so a
		// held message carries a snapshot up to one hold window old. Its delivery is
		// a closure that may be forwarded to whichever process owns the pane's
		// writer lease, and a closure does not cross a process boundary — a stale
		// trailer beats a trailer that silently vanishes on the forwarding path.
		return sendPromptToNativePane(task, bound.paneId, await withEpilogue(prompt, opts.epilogue), { hold: true, verify, ...(opts.releaseCheck ? { localRelease: true } : {}), ...(opts.fate ? { fate: opts.fate } : {}) });
	}
	const gatedPane = await handoffPaneBehindPrompt(task, target, native);
	if (gatedPane) return holdHandoffBehindPrompt(task, gatedPane, prompt, native, opts.epilogue, opts.fate);
	if (native) {
		const text = await withEpilogue(prompt, opts.epilogue);
		return target.kind === "pane"
			? sendPromptToNativePane(task, target.paneId, text, opts)
			: sendPromptToNativeAgentPane(task, text, opts);
	}
	// Nothing is held, so this send IS the whole turn: the trailer just rides on
	// the end of the text instead of being typed as its own stage.
	const text = await withEpilogue(prompt, opts.epilogue);
	const outcome =
		target.kind === "pane"
			? await sendPromptToPane(task, target.paneId, text)
			: await sendPromptToAgentPane(task, text, task.sessionState?.panes);
	return agentPromptDeliveryFromPaneInput(outcome);
}

/**
 * A harness task has no pane: the text joins its on-disk inbox, for the running turn's next step or a turn of
 * its own (H4a-2). `held`, since nothing reached the agent yet; the trailer is built now, as on native.
 */
async function deliverHarnessPrompt(
	task: Task,
	prompt: string,
	target: ScheduledMessageTarget,
	epilogue: AgentPromptEpilogue | undefined,
	origin: HarnessInboxOrigin | undefined,
	chatId?: string,
	messageId?: string,
	composed?: true,
	afterTurn?: { about?: string },
): Promise<AgentPromptDelivery> {
	if (chatId && !hasChat(task, chatId)) return { status: "not-delivered", reason: "pane-absent", detail: "this dev3 conversation is unavailable on this task" };
	if (!chatId && target.kind === "pane") return { status: "not-delivered", reason: "pane-absent", detail: "a harness task has no panes" };
	try {
		const { enqueueHarnessPrompt } = await import("./rpc-handlers/harness-conversation");
		// The user's own words go bare, as typed: they can take them back into the message field.
		await enqueueHarnessPrompt(task, origin === "user" ? prompt : await withEpilogue(prompt, epilogue), { origin, ...(chatId ? { chatId } : {}), ...(messageId ? { id: messageId } : {}), ...(composed ? { composed } : {}), ...(afterTurn ? { afterTurn } : {}) });
		return { status: "held", reason: AGENT_PROMPT_QUEUED_FOR_HARNESS, detail: afterTurn ? "queued for the harness agent: it goes when a running turn ends, or starts the next one" : "queued for the harness agent: it steers a running turn at its next step, or starts the next one" };
	} catch (error) {
		return { status: "not-delivered", reason: error instanceof HarnessInboxFullError ? AGENT_PROMPT_HARNESS_FULL : "harness-refused", detail: String((error as Error)?.message ?? error) };
	}
}

/**
 * The hook side of a held message. A drained message is never typed, so the receipt
 * left for its prompt-submit hook is taken back: it would otherwise sit there and
 * swallow the user's own prompt if they ever typed the same text.
 */
function hookOffer(
	task: Task,
	prompt: string,
	opts: { epilogue?: AgentPromptEpilogue; hook?: Pick<HookDeliverable, "text" | "delivered" | "notice"> },
): HookDeliverable | undefined {
	const hook = opts.hook;
	if (!hook) return undefined;
	return {
		text: hook.text,
		...(hook.notice ? { notice: hook.notice } : {}),
		delivered: () => {
			retractDev3TypedPrompt(task.id, prompt);
			hook.delivered();
		},
		...(opts.epilogue ? { trailer: opts.epilogue } : {}),
	};
}

/** The pane a held message waits for, and the agent it is bound to there, if any. */
async function heldMessagePane(task: Task, target: ScheduledMessageTarget, author: ScheduledMessageAuthor | null): Promise<HeldMessageTarget> {
	if (target.kind === "pane") return { ok: true, paneId: target.paneId, author };
	return resolveMainAgentTarget(task);
}

/**
 * A hand-off aimed at a pane that shows a prompt joins that pane's hold. A re-click on
 * the same text adds no second copy: nothing visible happened, so re-clicks are likely.
 */
async function holdHandoffBehindPrompt(
	task: Task,
	paneId: string,
	prompt: string,
	native: boolean,
	epilogue: AgentPromptEpilogue | undefined,
	fate: HeldMessageFate | undefined,
): Promise<AgentPromptDelivery> {
	const text = native ? await withEpilogue(prompt, epilogue) : prompt;
	const key = agentMessageHoldKey(native ? "native" : "tmux", task.id, paneId);
	let delivery: AgentPromptDelivery;
	if (agentMessageAlreadyHeld(key, text)) {
		delivery = { ...agentPromptHeld(0, true), paneId };
	} else {
		delivery = native
			? await sendPromptToNativePane(task, paneId, text, { hold: true, ...(fate ? { fate } : {}) })
			: await holdMessageForPane(task, paneId, prompt, epilogue, undefined, undefined, fate);
		// A native pane owned by another app process holds it there and cannot say why;
		// it was routed here only because this pane shows a prompt.
		if (native && delivery.status === "held") delivery = { ...agentPromptHeld(0, true), paneId };
	}
	if (delivery.reason === AGENT_PROMPT_HELD_BEHIND_PROMPT) await announceHeldBehindPrompt(task);
	return delivery;
}

/**
 * The pane an unheld hand-off would type into, when that pane shows a prompt. Asked only
 * when some pane of the task does, so the everyday hand-off resolves nothing extra.
 */
export async function handoffPaneBehindPrompt(
	task: Task,
	target: ScheduledMessageTarget,
	native = taskTerminalBackendIdentity(task) === "native",
): Promise<string | null> {
	if (routesToHarness(task, target)) return null;
	const prompted = agentPromptLedger.promptPanes(task.id);
	if (prompted.size === 0) return null;
	const paneId =
		target.kind === "pane"
			? target.paneId
			: native
				? await resolveNativeAgentPane(task.id)
				: await resolveHandoffPane(task);
	if (!paneId || !prompted.has(paneId)) return null;
	// A stranded turn keeps its own refusal: the user has to press Enter there first.
	return !native && hasStrandedAgentMessage(agentMessageHoldKey("tmux", task.id, paneId)) ? null : paneId;
}

/** A click that typed nothing has to say so, or the button looks broken (#2342). */
export async function announceHeldBehindPrompt(task: Task): Promise<void> {
	try {
		const { pushCliToast } = await import("./rpc-handlers/shared");
		pushCliToast({
			taskId: task.id,
			projectId: task.projectId,
			message: "The agent is showing a prompt. dev3 sends this after you answer it.",
			messageKey: "kanban.handoffHeldBehindPrompt",
			level: "info",
		});
	} catch (err) {
		log.warn("could not announce a hand-off held behind a prompt", { taskId: task.id.slice(0, 8), error: String(err) });
	}
}
