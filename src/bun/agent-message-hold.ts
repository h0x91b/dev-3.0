/**
 * The held `dev3 message`: the WHOLE message — its text and its Enter — waits for the
 * pane to go quiet, so nothing an agent sends is typed into the middle of the line the
 * user is writing (issue #1495).
 *
 * Rules, all load-bearing:
 *  - Nothing reaches the pane before the hold releases. The text used to go in the
 *    moment it arrived and only the Enter was held, which is exactly how a peer's
 *    message got mixed into a half-written prompt.
 *  - ONE hold per pane, never a queue of Enters. Several messages stack their TEXTS
 *    in arrival order and end in exactly one Enter; two Enters for two stacked
 *    messages would split the burst again, which is the original defect.
 *  - Every message after the first is typed behind a blank line. An envelope ends
 *    without a newline, so a burst used to reach the receiver as
 *    `</dev3-ai-message><dev3-ai-message>` on one line, with no boundary between two
 *    senders' reports (issue #1608).
 *  - The newest registration wins the submit closure, because it carries the freshest
 *    pane pin; the ceiling deadline stays with the FIRST undelivered message.
 *  - A MESSAGE-driven wait keeps the ceiling; the user's typing has none, and its quiet
 *    window is four times longer, because a pause to think is part of writing a line. A
 *    stream of senders cannot hold a receiver hostage, but the user's own typing
 *    outranks every deadline — his wait ends with his Enter or with a long silence.
 *  - That typing is ONE clock per task (the last keystroke), not a flag on a hold. A
 *    keystroke that lands while a release is typing still counts, and one old keystroke
 *    can never follow a backlog through every later turn (the ~30-minute delay of
 *    `decisions/2026/09/27/batch-held-backlog-and-clock-human-typing.md`).
 *  - A backlog that does not fit one terminal read goes out as ONE turn: up to
 *    {@link AGENT_MESSAGE_BATCH_MAX_MESSAGES} messages (and
 *    {@link AGENT_MESSAGE_BATCH_MAX_BYTES}) are written to a file, oldest first, and
 *    one short envelope pointing at it is typed. A burst that fits is typed as-is; a
 *    batch that cannot be written falls back to one turn per read.
 *  - The user's own plain Enter releases the hold at once: he submitted his line, so
 *    the input box is no longer his and he should watch the message arrive. Not a hold
 *    of only {@link HeldMessageFate.afterTurn} messages: they would join the turn he started.
 *  - No Enter is sent when no text landed — an Enter into an unknown input box would
 *    submit whatever is sitting in it.
 *  - A pane the user scrolled up (tmux copy mode) DEFERS the hold instead of dropping
 *    it: whatever was refused stays held, retried every quiet window, and nothing
 *    forces the pane out of its mode. Only the pane going away ends such a hold.
 *  - A turn whose text landed but whose Enter could not follow is STRANDED: dev3 never
 *    presses Enter on it, because the user may have typed a draft behind it. Only the
 *    agent's own prompt-submit hook reporting a submission that contains every landed
 *    text releases it (a raw keystroke Enter does not: it may have hit copy mode, a
 *    picker, or another pane). Until then later messages wait behind it, the pane is
 *    probed each quiet window, and a gone pane drops it — both said out loud.
 *  - A message bound to one agent process is checked again when the hold releases. If
 *    that agent is no longer the one in the pane it is dropped and reported, never
 *    typed into whatever runs there now (#1809).
 *  - Putting anything back never overwrites a hold that started meanwhile; the
 *    leftovers go in front of it, so arrival order survives.
 *  - A busy Claude agent can take its messages through its PostToolUse hook instead
 *    ({@link claimHeldAgentMessagesForHook}). Each message goes out exactly once: the
 *    claim and the release both take messages out of the hold synchronously, so
 *    whichever runs first wins and the other finds nothing. Only leading messages that
 *    opted in are claimed, and a stranded turn is never claimed around. Order can still
 *    invert while a release is typing: its leftovers rejoin the hold only afterwards.
 *    A claim counts as delivered only once the hook acknowledges it; otherwise it is
 *    held again ({@link AGENT_MESSAGE_HOOK_ACK_TIMEOUT_MS}).
 *  - A pane showing an interactive prompt — a permission menu, a plan approval, a
 *    question picker — gets NOTHING typed into it (issue #2342): a digit picks a row and
 *    the Enter approves what is highlighted. Its messages wait, in order and with no
 *    ceiling, retried every quiet window, and go out one quiet window after the prompt
 *    closes. The gate sits in the release itself, so the user's own Enter (which may be
 *    the one that answered the picker) cannot push them into the next prompt either.
 *    Only the agent's hooks, the pane dying, or the user's "send now" open the gate
 *    ({@link sendHeldAgentMessagesNow}); a hook claim is not gated — no tool runs while
 *    its agent is in a prompt.
 *  - In memory. What the USER wrote also has a copy on disk (`held-copies.ts`), told
 *    through {@link HeldMessageFate}; an agent's message is lost with the app.
 *
 * Only `dev3 message` (immediate and "Send later") is held. Button hand-offs — Create
 * PR, commit, rebase, bug-hunter prompts — type and submit at once, except into a pane
 * showing a prompt: those join the hold behind it (`agent-prompt-delivery.ts`).
 */

import { AGENT_MESSAGE_BURST_SEPARATOR } from "../shared/agent-message-envelope";
import { submissionMatchesTypedText } from "../shared/agent-terminal-prompt";
import { AGENT_MESSAGE_SPILL_THRESHOLD_BYTES } from "../shared/types";
import { utf8Length } from "../shared/pane-input";
import {
	AGENT_MESSAGE_HOLD_CEILING_MS,
	AGENT_MESSAGE_HOLD_HUMAN_IDLE_MS,
	AGENT_MESSAGE_HOLD_IDLE_MS,
} from "../shared/agent-message-hold-timing";
import { agentPromptLedger } from "./agent-prompt-ledger";
import { createLogger } from "./logger";
import { restartGate } from "./restart-gate";

const log = createLogger("agent-message-hold");

/**
 * What one typing step did: `landed`, `deferred` (the pane is only scrolled up, nothing
 * was sent, try again later) or `failed` (nothing to wait for).
 */
export type HeldDeliveryResult = "landed" | "deferred" | "failed";

/** What the hold tells whoever is watching the pane, so a stuck or lost message is never silent. */
export type HeldAgentMessageReport =
	| { kind: "stranded"; waiting: number }
	/** `paths`: batch files that still hold the undelivered messages, so they stay readable. */
	| { kind: "dropped"; messages: number; why: string; paths?: string[] };

/** A `verify` verdict: nobody wants this message any more, so it goes quietly. Not a failure. */
export const HELD_MESSAGE_WITHDRAWN = "";

/**
 * Characters one hook drain may hand the agent. Claude Code saves any hook context
 * over 10 000 characters to a file and shows only a preview; this stays clear of it.
 */
export const AGENT_MESSAGE_HOOK_MAX_CHARS = 9_000;

/** At most this many messages go into one batch file; the rest wait for the next turn. */
export const AGENT_MESSAGE_BATCH_MAX_MESSAGES = 50;

/** …and at most this many bytes, so one turn never hands the agent an unbounded file. */
export const AGENT_MESSAGE_BATCH_MAX_BYTES = 256 * 1024;

/** A backlog already written to a file: the pointer to type, and how to type it. */
export interface HeldMessageBatch {
	/** The pointer envelope exactly as typed — what a submission must contain to release it. */
	text: string;
	bytes: number;
	path: string;
	deliver: (separator: string) => HeldDeliveryResult | Promise<HeldDeliveryResult>;
	/**
	 * Undo the batch when its pointer was refused before anything was typed: delete the
	 * file and take back the receipt. The originals are batched afresh next time, so a
	 * pane left in copy mode must not leave a file and a receipt behind every window.
	 */
	discard?: () => void | Promise<void>;
}

/** What became of one held message. `held` is told at once, then `landed` or `lost`; never both. */
export interface HeldMessageFate {
	/** This process holds it now. Never told for a pane another dev3 process owns. */
	held?: () => void;
	/** The text was typed and submitted, or a hook took it. */
	landed?: () => void;
	/** It was dropped, or its Enter failed. */
	lost?: () => void;
	/** It must not join a turn: the user's own Enter starts one, so that does not release it. */
	afterTurn?: true;
}

/** One message waiting for a pane: how to type it, how big it is, and how to submit the burst. */
export interface HeldAgentMessage {
	/** The message's own text, without separator — what a submission must contain to release a stranded turn. */
	text: string;
	/**
	 * Types this message's text, prefixed by `separator`. The hold passes the empty
	 * string to the message that opens a burst and
	 * {@link AGENT_MESSAGE_BURST_SEPARATOR} to every one after it: position in the
	 * burst is knowable here and nowhere else.
	 */
	deliver: (separator: string) => HeldDeliveryResult | Promise<HeldDeliveryResult>;
	/**
	 * UTF-8 bytes this message types. The receiving CLI chunks what ONE pty read hands
	 * it, not what one paste contained, so three messages released together are one
	 * stream to it — and the cap that keeps a single message inside one read means
	 * nothing unless the burst obeys it too. See {@link release}.
	 */
	bytes: number;
	/**
	 * Optional trailer typed ONCE after the whole burst, just before the Enter —
	 * the coordinator's board snapshot. It belongs here rather than on each
	 * message for both reasons that matter: a burst is one agent turn and must
	 * carry one snapshot, and the text is built at release time, so a message
	 * that waited a full minute still ends on a board that is seconds old.
	 *
	 * `budgetBytes` is what is left of one pty read after the messages. A trailer
	 * that does not fit is dropped by the adapter: a stale board costs a snapshot,
	 * a split stream can cost the messages themselves.
	 */
	epilogue?: (budgetBytes: number) => boolean | Promise<boolean>;
	/** The single Enter that ends the whole burst. */
	submit: () => HeldDeliveryResult | Promise<HeldDeliveryResult>;
	/** Whether the pane still exists; probed while a turn is stranded. Absent means "assume yes". */
	alive?: () => boolean | Promise<boolean>;
	/** Where stranding and drops are reported; the newest registration wins, like `submit`. */
	report?: (event: HeldAgentMessageReport) => void;
	/**
	 * Writes these texts (oldest first) to one file and returns the pointer to type in
	 * their place, or `null` to keep typing them one by one. Absent means no batching.
	 * The newest registration wins, like `submit`.
	 */
	batch?: (texts: string[]) => Promise<HeldMessageBatch | null>;
	/**
	 * Asked when the hold releases, before anything is typed: null when this message may
	 * still go to this pane, otherwise why not. A message bound to one agent that is no
	 * longer the one in the pane is dropped and reported, never typed. Absent means "yes".
	 * {@link HELD_MESSAGE_WITHDRAWN} drops it without a report.
	 */
	verify?: () => Promise<string | null>;
	fate?: HeldMessageFate;
	/**
	 * Present when the agent's own PostToolUse hook may take this message instead of
	 * the pane. Absent means typed only (external senders, other harnesses).
	 */
	hook?: HookDeliverable;
}

/** How a held message reads when a hook delivers it, and who to tell once it did. */
export interface HookDeliverable {
	/** The full envelope, or its spill pointer when the body is over the hook cap. */
	text: string;
	/** Called once the hook took it: the delivery receipt. */
	delivered: () => void;
	/**
	 * One line for the user, since hook context never shows in the pane the way typed
	 * text did: who sent it and its subject.
	 */
	notice?: string;
	/**
	 * Text added once after the whole drain, like the typed epilogue: the coordinator's
	 * board snapshot. The newest message's trailer wins; null or too long adds nothing.
	 */
	trailer?: { (budgetBytes?: number): Promise<string | null>; lost?: () => void };
}

/**
 * One typing step. A batch pointer is one step that stands for `originals`: those are
 * what goes back in the queue when the pointer was never typed.
 */
type HeldDelivery = Pick<HeldAgentMessage, "deliver" | "bytes" | "text" | "verify" | "hook" | "fate"> & {
	originals?: HeldDelivery[];
	path?: string;
	discard?: HeldMessageBatch["discard"];
};

/** How many messages a step stands for. */
function messageCount(deliveries: readonly HeldDelivery[]): number {
	return deliveries.reduce((n, d) => n + (d.originals?.length ?? 1), 0);
}

/** The messages back in their own form, a batch pointer unfolded into what it stood for. */
function unfold(deliveries: readonly HeldDelivery[]): HeldDelivery[] {
	return deliveries.flatMap((d) => d.originals ?? [d]);
}

function announce(fate: "held" | "landed" | "lost", hold: Hold, deliveries: readonly HeldDelivery[]): void {
	for (const delivery of unfold(deliveries)) {
		try {
			delivery.fate?.[fate]?.();
		} catch (err) {
			log.warn("held agent message fate callback failed", { ...hold.context, fate, error: String(err) });
		}
	}
}

function batchPaths(deliveries: readonly HeldDelivery[]): string[] | undefined {
	const paths = deliveries.flatMap((d) => (d.path ? [d.path] : []));
	return paths.length > 0 ? paths : undefined;
}

interface Hold {
	timer: ReturnType<typeof setTimeout> | null;
	/** When the first still-undelivered message landed — the ceiling is measured from it. */
	firstAt: number;
	/** Every message waiting for this pane, in arrival order, with the bytes each types. */
	deliveries: HeldDelivery[];
	/** Typed once after them all; the newest registration wins, like `submit`. */
	epilogue: HeldAgentMessage["epilogue"];
	submit: HeldAgentMessage["submit"];
	alive: HeldAgentMessage["alive"];
	report: HeldAgentMessage["report"];
	batch: HeldAgentMessage["batch"];
	context: Record<string, string>;
	/**
	 * Steps whose text landed in the pane with no Enter after them. Non-null means the turn
	 * is stranded: nothing is typed and nothing is submitted until a matching submission.
	 */
	stranded: HeldDelivery[] | null;
	/** The last release found the pane in copy mode; retry on the quiet window, not the ceiling. */
	modeDeferred: boolean;
	/** The pane shows a prompt: nothing is typed, the quiet window repeats, no ceiling. */
	promptHeld: boolean;
}

const holds = new Map<string, Hold>();

/** Panes a hold is typing into, and panes claimed by a user's click or an agent's quit command: neither may cut into the other. */
const releasing = new Map<string, Hold>();
const claimed = new Set<string>();
const typingEndedListeners = new Set<(taskId: string, paneId: string) => void>();

/** Whether dev3 is typing into this pane: text may be in the box with the Enter still to come. */
export function isPaneBeingTyped(taskId: string, paneId: string): boolean {
	return (["tmux", "native"] as const).some((backend) => {
		const key = agentMessageHoldKey(backend, taskId, paneId);
		return claimed.has(key) || releasing.has(key);
	});
}

/** Told once {@link isPaneBeingTyped} may be false again. */
export function onPaneTypingEnded(listener: (taskId: string, paneId: string) => void): void {
	typingEndedListeners.add(listener);
}

function announceTypingEnded(key: string): void {
	const taskId = taskOfKey(key);
	if (taskId) for (const listener of typingEndedListeners) listener(taskId, paneOfKey(key));
}

/**
 * Runs `type` with this pane kept from held messages, which wait another quiet window. Null, and nothing runs, while
 * dev3 is already typing there or a stranded turn sits in the box: an Enter would submit both as one.
 */
export async function withPaneToType<T>(key: string, type: () => Promise<T>): Promise<T | null> {
	return hasStrandedAgentMessage(key) ? null : withPaneClaimed(key, type);
}

/** {@link withPaneToType} for keys that clear the box first, so a stranded turn does not refuse them. */
export async function withPaneClaimed<T>(key: string, type: () => Promise<T>): Promise<T | null> {
	if (claimed.has(key) || releasing.has(key)) return null;
	claimed.add(key);
	try {
		return await type();
	} finally {
		claimed.delete(key);
		announceTypingEnded(key);
	}
}

/** When the user last typed into each task's terminals — see the module rules. */
const lastHumanInputAt = new Map<string, number>();

/** The pane a message is held for. Two backends can name the same pane id. */
export function agentMessageHoldKey(backend: "tmux" | "native", taskId: string, paneId: string): string {
	return `${backend}:${taskId}:${paneId}`;
}

function taskOfKey(key: string): string | undefined {
	return key.split(":")[1];
}

/** The pane id a hold key names; a pane id may itself contain a colon. */
function paneOfKey(key: string): string {
	return key.split(":").slice(2).join(":");
}

function promptOpenFor(key: string): boolean {
	const task = taskOfKey(key);
	return task !== undefined && agentPromptLedger.isPromptOpen(task, paneOfKey(key));
}

/** Whether the user typed into this task's terminals at or after `at`. */
export function humanTypedSince(taskId: string, at: number): boolean {
	return (lastHumanInputAt.get(taskId) ?? -Infinity) >= at;
}

/** What is left of the user's own quiet window after his last keystroke in this task. */
function humanWaitMs(key: string, now: number): number {
	const task = taskOfKey(key) ?? "";
	const at = lastHumanInputAt.get(task);
	if (at === undefined) return 0;
	const wait = at + AGENT_MESSAGE_HOLD_HUMAN_IDLE_MS - now;
	if (wait > 0) return wait;
	lastHumanInputAt.delete(task);
	return 0;
}

function delayFor(key: string, hold: Hold, now: number): number {
	// A spent ceiling would turn a scrolled-up pane into a zero-delay retry loop.
	const quiet = hold.modeDeferred || hold.promptHeld
		? AGENT_MESSAGE_HOLD_IDLE_MS
		: Math.max(0, Math.min(AGENT_MESSAGE_HOLD_IDLE_MS, hold.firstAt + AGENT_MESSAGE_HOLD_CEILING_MS - now));
	// The user's typing outranks the ceiling: his window has no deadline behind it.
	return Math.max(quiet, humanWaitMs(key, now));
}

function rearm(key: string, hold: Hold, now: number): number {
	if (hold.timer) clearTimeout(hold.timer);
	if (hold.stranded) {
		hold.timer = setTimeout(() => void probe(key, hold), AGENT_MESSAGE_HOLD_IDLE_MS);
		return AGENT_MESSAGE_HOLD_IDLE_MS;
	}
	const delay = delayFor(key, hold, now);
	hold.timer = setTimeout(() => void release(key, hold), delay);
	return delay;
}

function report(hold: Hold, event: HeldAgentMessageReport): void {
	try {
		hold.report?.(event);
	} catch (err) {
		log.warn("held agent message report failed", { ...hold.context, error: String(err) });
	}
}

/** A stranded turn is never retried; it only checks that its pane still exists. */
async function probe(key: string, hold: Hold): Promise<void> {
	if (holds.get(key) !== hold || !hold.stranded) return;
	let alive = true;
	try {
		alive = hold.alive ? await hold.alive() : true;
	} catch (err) {
		// Not knowing is not "gone": dropping on a failed probe would lose the messages.
		log.warn("held agent message pane probe failed", { ...hold.context, error: String(err) });
	}
	if (holds.get(key) !== hold || !hold.stranded) return;
	if (alive) {
		rearm(key, hold, Date.now());
		return;
	}
	holds.delete(key);
	log.warn("stranded agent message dropped: the pane is gone", {
		...hold.context,
		waiting: String(hold.deliveries.length),
	});
	report(hold, {
		kind: "dropped",
		messages: messageCount(hold.stranded) + messageCount(hold.deliveries),
		why: "the agent pane is gone",
		paths: batchPaths([...hold.stranded, ...hold.deliveries]),
	});
	announce("lost", hold, [...hold.stranded, ...hold.deliveries]);
}

/**
 * Hold `message` for this pane until the traffic into it goes quiet, and report how
 * long that will be. Joins the hold already waiting for the same pane, so a burst of
 * messages lands as one paste sequence ended by exactly one Enter.
 */
export function holdAgentMessage(key: string, message: HeldAgentMessage, context: Record<string, string>): number {
	const now = Date.now();
	const existing = holds.get(key);
	const hold: Hold = existing ?? {
		timer: null,
		firstAt: now,
		deliveries: [],
		epilogue: message.epilogue,
		submit: message.submit,
		alive: message.alive,
		report: message.report,
		batch: message.batch,
		context,
		stranded: null,
		modeDeferred: false,
		promptHeld: false,
	};
	hold.deliveries.push({
		deliver: message.deliver,
		bytes: message.bytes,
		text: message.text,
		verify: message.verify,
		...(message.hook ? { hook: message.hook } : {}),
		...(message.fate ? { fate: message.fate } : {}),
	});
	announce("held", hold, hold.deliveries.slice(-1));
	hold.epilogue = message.epilogue;
	hold.submit = message.submit;
	hold.alive = message.alive;
	hold.report = message.report;
	hold.batch = message.batch;
	hold.context = context;
	if (!hold.stranded && promptOpenFor(key)) hold.promptHeld = true;
	holds.set(key, hold);
	const delay = rearm(key, hold, now);
	log.info("agent message held", {
		...context,
		delayMs: String(delay),
		heldForMs: String(now - hold.firstAt),
		waiting: String(hold.deliveries.length),
		humanHeld: String(humanWaitMs(key, now) > 0),
		promptHeld: String(hold.promptHeld),
	});
	publishPromptHeldCount(taskOfKey(key));
	return delay;
}

/**
 * Whether the message just held for this pane waits behind an open prompt — the
 * sender's verdict, so it neither resends nor assumes it was ignored.
 */
export function agentMessageHeldBehindPrompt(key: string): boolean {
	return holds.get(key)?.promptHeld === true;
}

/**
 * A human typed into one of this task's terminals — restart the task's typing clock and
 * push every message held for it back to a full human window, with no ceiling.
 *
 * The clock is kept even when nothing is held: a keystroke that lands while a release is
 * typing must still delay whatever that release leaves behind.
 *
 * Task-wide, not per-pane, on purpose: a tmux client types into whichever pane is
 * active, so the keystrokes carry no pane of their own.
 *
 * Returns how many holds were pushed back.
 */
export function deferHeldAgentMessagesForTask(taskId: string): number {
	const now = Date.now();
	lastHumanInputAt.set(taskId, now);
	if (holds.size === 0) return 0;
	let deferred = 0;
	for (const [key, hold] of holds) {
		if (taskOfKey(key) !== taskId || hold.stranded) continue;
		const delay = rearm(key, hold, now);
		deferred += 1;
		log.info("agent message deferred by human typing", {
			...hold.context,
			delayMs: String(delay),
			heldForMs: String(now - hold.firstAt),
		});
	}
	return deferred;
}

/**
 * The user submitted his own line — deliver everything held for this task NOW, so he
 * sees the message arrive instead of wondering where it went. Returns how many holds
 * were released.
 */
export function flushHeldAgentMessagesForTask(taskId: string): number {
	// His line is submitted, so the box is free: nothing may keep waiting for his typing.
	lastHumanInputAt.delete(taskId);
	if (holds.size === 0) return 0;
	let flushed = 0;
	for (const [key, hold] of [...holds]) {
		// A keystroke Enter proves nothing about a stranded box — see the module rules.
		if (taskOfKey(key) !== taskId || hold.stranded) continue;
		if (hold.deliveries.every((delivery) => delivery.fate?.afterTurn)) {
			rearm(key, hold, Date.now());
			continue;
		}
		log.info("agent message released by the user's own submit", hold.context);
		void release(key, hold);
		flushed += 1;
	}
	return flushed;
}

/**
 * The agent's prompt-submit hook reported `submitted` for this task. Every stranded
 * turn whose landed texts are ALL inside it was submitted — by whoever pressed Enter —
 * so the messages behind it may now go out as their own fresh turn. Anything that does
 * not contain them all (edited away, another pane, a different prompt) changes nothing.
 * Returns how many stranded turns this released.
 */
export function releaseStrandedAgentMessagesOnSubmission(taskId: string, submitted: string): number {
	if (holds.size === 0) return 0;
	let released = 0;
	for (const [key, hold] of holds) {
		if (taskOfKey(key) !== taskId || !hold.stranded) continue;
		if (!hold.stranded.every((step) => submissionMatchesTypedText(submitted, step.text))) continue;
		released += 1;
		log.info("stranded agent message turn released by a matching submission", {
			...hold.context,
			waiting: String(hold.deliveries.length),
		});
		announce("landed", hold, hold.stranded);
		hold.stranded = null;
		hold.modeDeferred = false;
		hold.firstAt = Date.now();
		if (hold.deliveries.length === 0) {
			if (hold.timer) clearTimeout(hold.timer);
			holds.delete(key);
			continue;
		}
		rearm(key, hold, Date.now());
	}
	return released;
}

/**
 * How long a hook claim waits for the hook to confirm it printed the messages. Past
 * it they go back in front of the pane's hold: a hook killed mid-turn or a socket
 * that timed out must cost a duplicate at worst, never a silent loss.
 */
export const AGENT_MESSAGE_HOOK_ACK_TIMEOUT_MS = 45_000;

/** What a hook drain hands the agent: the envelopes, burst-separated, and how many. */
export interface HookClaim {
	text: string;
	messages: number;
	/** One line per message that has a notice, for the user. */
	notices: string[];
	/** Pass to {@link acknowledgeHookClaim} once the hook printed the text. */
	claimId: string;
}

interface PendingHookClaim {
	key: string;
	hold: Hold;
	deliveries: HeldDelivery[];
	timer: ReturnType<typeof setTimeout>;
}

const pendingHookClaims = new Map<string, PendingHookClaim>();

/**
 * The agent in this pane just finished a tool call, so it is mid-turn and will read
 * hook context before its next step. Take the leading held messages that allow it,
 * up to `budgetChars` in total, and return them as one block. Whatever is left keeps
 * its hold and its timer. Returns null when nothing was taken.
 */
export async function claimHeldAgentMessagesForHook(key: string, budgetChars: number): Promise<HookClaim | null> {
	const hold = holds.get(key);
	if (!hold || hold.stranded) return null;
	let used = 0;
	let count = 0;
	for (const delivery of hold.deliveries) {
		if (!delivery.hook) break;
		const cost = delivery.hook.text.length + (count === 0 ? 0 : AGENT_MESSAGE_BURST_SEPARATOR.length);
		if (used + cost > budgetChars) break;
		used += cost;
		count += 1;
	}
	if (count === 0) return null;
	// Synchronous take: a release that starts after this line finds only the rest.
	const taken = hold.deliveries.splice(0, count);
	if (hold.deliveries.length === 0) {
		if (hold.timer) clearTimeout(hold.timer);
		holds.delete(key);
	}
	if (hold.promptHeld) publishPromptHeldCount(taskOfKey(key));
	const kept: HeldDelivery[] = [];
	for (const delivery of taken) {
		let refusal: string | null = null;
		try {
			refusal = delivery.verify ? await delivery.verify() : null;
		} catch (err) {
			refusal = `the addressed agent could not be verified (${String(err)})`;
		}
		if (refusal === null) {
			kept.push(delivery);
			continue;
		}
		log.warn("hook-claimed agent message dropped: its agent is not the one in this pane", { ...hold.context, why: refusal });
		report(hold, { kind: "dropped", messages: 1, why: refusal });
		announce("lost", hold, [delivery]);
	}
	if (kept.length === 0) return null;
	const claimId = crypto.randomUUID();
	pendingHookClaims.set(claimId, {
		key,
		hold,
		deliveries: kept,
		timer: setTimeout(() => restoreUnacknowledgedClaim(claimId), AGENT_MESSAGE_HOOK_ACK_TIMEOUT_MS),
	});
	const parts = kept.map((d) => d.hook?.text ?? "");
	const trailer = await hookTrailer(hold, kept[kept.length - 1], budgetChars - used - AGENT_MESSAGE_BURST_SEPARATOR.length);
	if (trailer) parts.push(trailer);
	log.info("held agent messages handed to the agent's tool hook", {
		...hold.context,
		messages: String(kept.length),
		chars: String(used),
		trailer: String(Boolean(trailer)),
		waiting: String(hold.deliveries.length),
	});
	const notices = kept.flatMap((d) => (d.hook?.notice ? [d.hook.notice] : []));
	return { text: parts.join(AGENT_MESSAGE_BURST_SEPARATOR), messages: kept.length, notices, claimId };
}

/**
 * The hook printed a claim's text: only now is it delivered, so only now its
 * receipts are written. Returns false for an unknown or already-restored claim.
 */
export function acknowledgeHookClaim(claimId: string): boolean {
	const pending = pendingHookClaims.get(claimId);
	if (!pending) return false;
	clearTimeout(pending.timer);
	pendingHookClaims.delete(claimId);
	for (const delivery of pending.deliveries) {
		try {
			delivery.hook?.delivered();
		} catch (err) {
			log.warn("hook delivery receipt failed", { ...pending.hold.context, error: String(err) });
		}
	}
	announce("landed", pending.hold, pending.deliveries);
	return true;
}

/** No ack arrived: the claimed messages go back in front of the pane's hold, older than anything held since. */
function restoreUnacknowledgedClaim(claimId: string): void {
	const pending = pendingHookClaims.get(claimId);
	if (!pending) return;
	pendingHookClaims.delete(claimId);
	log.warn("hook-claimed agent messages were never confirmed; holding them again", {
		...pending.hold.context,
		messages: String(pending.deliveries.length),
	});
	const now = Date.now();
	const current = holds.get(pending.key);
	if (current) {
		current.deliveries.unshift(...pending.deliveries);
		if (!current.stranded) rearm(pending.key, current, now);
		return;
	}
	const restored: Hold = { ...pending.hold, timer: null, firstAt: now, deliveries: pending.deliveries, stranded: null, modeDeferred: false, promptHeld: false };
	holds.set(pending.key, restored);
	rearm(pending.key, restored, now);
}

/** The drain's trailer when it fits what is left of the budget; a failure costs only the trailer. */
async function hookTrailer(hold: Hold, newest: HeldDelivery, budgetChars: number): Promise<string | null> {
	if (!newest.hook?.trailer || budgetChars <= 0) return null;
	try {
		const trailer = await newest.hook.trailer(budgetChars);
		if (!trailer) return null;
		if (trailer.length <= budgetChars) return trailer;
		newest.hook.trailer.lost?.();
		return null;
	} catch (err) {
		log.warn("hook drain trailer failed", { ...hold.context, error: String(err) });
		return null;
	}
}

/** Bytes the boundary between two messages costs, counted like the messages themselves. */
const SEPARATOR_BYTES = utf8Length(AGENT_MESSAGE_BURST_SEPARATOR);

/**
 * How many of `deliveries` may be typed in one turn: as many as fit one pty read, and
 * never fewer than one — a message already sized to the cap must still go out.
 *
 * The cap is per RELEASE, not per message, because the receiving CLI splits what one
 * read hands it: three 600-byte envelopes released together are 1 800 bytes of one
 * stream, and its first chunk is exactly the piece that gets dropped (issue #1608).
 */
function burstFitCount(deliveries: readonly HeldDelivery[]): number {
	let typed = 0;
	for (const [index, delivery] of deliveries.entries()) {
		const cost = delivery.bytes + (index === 0 ? 0 : SEPARATOR_BYTES);
		if (index > 0 && typed + cost > AGENT_MESSAGE_SPILL_THRESHOLD_BYTES) return index;
		typed += cost;
	}
	return deliveries.length;
}

/**
 * Put `deliveries` (and an unsubmitted turn, if any) back for `key` after a release.
 * A message that arrived while the release was typing already started a fresh hold;
 * the leftovers are OLDER, so they go in front of it rather than replacing it.
 */
function requeue(
	key: string,
	from: Hold,
	deliveries: HeldDelivery[],
	carry: Pick<Hold, "stranded" | "modeDeferred">,
): void {
	const now = Date.now();
	const fresh = holds.get(key);
	if (fresh) {
		fresh.deliveries.unshift(...deliveries);
		fresh.stranded = carry.stranded;
		fresh.modeDeferred ||= carry.modeDeferred;
		rearm(key, fresh, now);
		return;
	}
	const next: Hold = { ...from, timer: null, firstAt: now, deliveries, promptHeld: false, ...carry };
	holds.set(key, next);
	rearm(key, next, now);
}

/** How many leading `deliveries` one batch file may carry: the message and the byte bound. */
function batchFitCount(deliveries: readonly HeldDelivery[]): number {
	let bytes = 0;
	let count = 0;
	for (const delivery of deliveries) {
		if (count === AGENT_MESSAGE_BATCH_MAX_MESSAGES) break;
		if (count > 0 && bytes + delivery.bytes > AGENT_MESSAGE_BATCH_MAX_BYTES) break;
		bytes += delivery.bytes;
		count += 1;
	}
	return count;
}

/**
 * Split what this release types from what waits for the next one. A burst that fits one
 * read is typed as-is. A larger backlog becomes ONE batch pointer when the adapter can
 * write it, and the old one-turn-per-read path when it cannot.
 */
async function planRelease(hold: Hold): Promise<{ going: HeldDelivery[]; waiting: HeldDelivery[] }> {
	const fits = burstFitCount(hold.deliveries);
	const perRead = { going: hold.deliveries.slice(0, fits), waiting: hold.deliveries.slice(fits) };
	if (fits === hold.deliveries.length || !hold.batch) return perRead;

	const count = batchFitCount(hold.deliveries);
	if (count <= fits) return perRead;
	const originals = hold.deliveries.slice(0, count);
	let batch: HeldMessageBatch | null = null;
	try {
		batch = await hold.batch(originals.map((d) => d.text));
	} catch (err) {
		log.warn("held agent message batch failed", { ...hold.context, error: String(err) });
	}
	if (!batch) return perRead;
	log.info("held agent messages go out as one batch file", {
		...hold.context,
		messages: String(count),
		path: batch.path,
		waiting: String(hold.deliveries.length - count),
	});
	const pointer: HeldDelivery = {
		deliver: batch.deliver,
		bytes: batch.bytes,
		text: batch.text,
		originals,
		path: batch.path,
		discard: batch.discard,
	};
	return { going: [pointer], waiting: hold.deliveries.slice(count) };
}

/**
 * Type the messages this release carries, in arrival order, then submit them as one
 * turn. Whatever did not fit stays held and lands in the next quiet window as its own
 * turn. A message that arrives while this is running starts a fresh hold — the pane is
 * mid-delivery, so joining it could interleave two pastes.
 */
async function release(key: string, hold: Hold): Promise<void> {
	// A newer hold may already own this pane; only the current one may release.
	if (holds.get(key) !== hold || hold.stranded) return;
	// A hold that waited behind a prompt asks first whether its pane still exists: a dead
	// pane fires no closing hook, and Send now must not type into a dead terminal.
	const promptOpen = promptOpenFor(key);
	if (promptOpen || hold.promptHeld) {
		const gone = await paneGoneBehindPrompt(key, hold);
		if (holds.get(key) !== hold || hold.stranded) return;
		if (gone) {
			dropGoneHold(key, hold);
			return;
		}
	}
	if (promptOpen && promptOpenFor(key)) {
		if (!hold.promptHeld) log.info("held agent message waits: the agent is showing a prompt", hold.context);
		hold.promptHeld = true;
		rearm(key, hold, Date.now());
		publishPromptHeldCount(taskOfKey(key));
		return;
	}
	if (holds.get(key) !== hold || hold.stranded) return;
	if (claimed.has(key) || releasing.has(key)) {
		// Not `rearm`: a spent ceiling would retry with no delay.
		if (hold.timer) clearTimeout(hold.timer);
		hold.timer = setTimeout(() => void release(key, hold), AGENT_MESSAGE_HOLD_IDLE_MS);
		return;
	}
	holds.delete(key);
	releasing.set(key, hold);
	// A planned restart lets a turn that has begun get its text and its Enter.
	const lease = restartGate.hold(`pane-turn:${key}`);
	try {
		await typeTurn(key, hold);
	} finally {
		lease.release();
		if (releasing.get(key) === hold) releasing.delete(key);
		announceTypingEnded(key);
	}
}

/** The typing half of {@link release}, once the hold is out of the map. */
async function typeTurn(key: string, hold: Hold): Promise<void> {
	if (hold.promptHeld) {
		hold.promptHeld = false;
		publishPromptHeldCount(taskOfKey(key));
	}
	if (hold.timer) clearTimeout(hold.timer);

	await dropUnverified(hold);
	if (hold.deliveries.length === 0) return;
	const { going, waiting } = await planRelease(hold);
	let typed = 0;
	const landedSteps: HeldDelivery[] = [];
	let deferredAt = -1;
	for (const [index, delivery] of going.entries()) {
		// The first message opens the turn; every later one needs a visible boundary,
		// because an envelope ends without a newline and would weld onto its predecessor.
		try {
			const result = await delivery.deliver(index === 0 ? "" : AGENT_MESSAGE_BURST_SEPARATOR);
			if (result === "deferred") {
				deferredAt = index;
				break;
			}
			if (result === "landed") landedSteps.push(delivery);
		} catch (err) {
			log.warn("held agent message text failed", { ...hold.context, error: String(err) });
		}
		typed += delivery.bytes + (index === 0 ? 0 : SEPARATOR_BYTES);
	}
	const landed = landedSteps.length > 0;

	if (deferredAt >= 0) {
		announce("lost", hold, going.slice(0, deferredAt).filter((step) => !landedSteps.includes(step)));
		// A pointer that never reached the box goes back as the messages it stood for;
		// the next release writes them again.
		const rest = [...unfold(going.slice(deferredAt)), ...waiting];
		if (landed) {
			strand(key, hold, landedSteps, rest, "the pane went into copy mode mid-turn");
			return;
		}
		// Nothing is in the box yet, so the whole turn simply waits for the pane.
		if (!hold.modeDeferred) log.info("held agent message deferred: the pane is in copy mode", hold.context);
		await discardUntyped(hold, going.slice(deferredAt));
		requeue(key, hold, rest, { stranded: null, modeDeferred: true });
		return;
	}
	if (!landed) {
		log.warn("held agent message landed nowhere; sending no Enter", hold.context);
		report(hold, { kind: "dropped", messages: messageCount(going), why: "no text reached the agent pane", paths: batchPaths(going) });
		announce("lost", hold, going);
		if (waiting.length > 0) requeue(key, hold, waiting, { stranded: null, modeDeferred: false });
		return;
	}
	// After the messages, before the Enter — so the burst is one turn that ends on
	// the board. A trailer that fails costs the snapshot, never the messages, and one
	// that would push the turn past a single read is dropped by the adapter.
	if (hold.epilogue) {
		try {
			await hold.epilogue(Math.max(0, AGENT_MESSAGE_SPILL_THRESHOLD_BYTES - typed - SEPARATOR_BYTES));
		} catch (err) {
			log.warn("held agent message epilogue failed", { ...hold.context, error: String(err) });
		}
	}
	let submitted: HeldDeliveryResult = "failed";
	try {
		submitted = await hold.submit();
	} catch (err) {
		log.warn("held agent message submit failed", { ...hold.context, error: String(err) });
	}
	if (submitted === "deferred") {
		strand(key, hold, landedSteps, waiting, "the pane went into copy mode before the Enter");
		return;
	}
	announce(submitted === "landed" ? "landed" : "lost", hold, landedSteps);
	announce("lost", hold, going.filter((step) => !landedSteps.includes(step)));
	if (waiting.length > 0) {
		log.info("held agent message burst split to stay inside one terminal read", {
			...hold.context,
			typedBytes: String(typed),
			sent: String(messageCount(going)),
			waiting: String(waiting.length),
		});
		// Its own turn, its own Enter, after another quiet window: the same closures the
		// newest registration left, so the next release still types against a fresh pin.
		requeue(key, hold, waiting, { stranded: null, modeDeferred: false });
	}
}

/**
 * A gated release still asks whether the pane exists: a pane that died with a prompt
 * open fires no closing hook, and its messages must end (reported) instead of waiting
 * forever. Not knowing is not "gone".
 */
async function paneGoneBehindPrompt(key: string, hold: Hold): Promise<boolean> {
	if (!hold.alive) return false;
	let alive = true;
	try {
		alive = await hold.alive();
	} catch (err) {
		log.warn("held agent message pane probe failed", { ...hold.context, error: String(err) });
	}
	if (alive) return false;
	const task = taskOfKey(key);
	if (task) agentPromptLedger.closePane(task, paneOfKey(key));
	return true;
}

/** The pane died behind a prompt: its messages end here, said out loud, never typed. */
function dropGoneHold(key: string, hold: Hold): void {
	holds.delete(key);
	if (hold.timer) clearTimeout(hold.timer);
	log.warn("held agent messages dropped: the pane is gone", { ...hold.context, waiting: String(hold.deliveries.length) });
	report(hold, {
		kind: "dropped",
		messages: messageCount(hold.deliveries),
		why: "the agent pane is gone",
		paths: batchPaths(hold.deliveries),
	});
	announce("lost", hold, hold.deliveries);
	publishPromptHeldCount(taskOfKey(key));
}

/** How many messages wait behind an open prompt in this task's panes. */
export function promptHeldAgentMessageCount(taskId: string): number {
	let count = 0;
	for (const [key, hold] of holds) {
		if (hold.promptHeld && taskOfKey(key) === taskId) count += messageCount(hold.deliveries);
	}
	return count;
}

/** Told whenever a task's count of messages waiting behind a prompt changes. */
export type PromptHeldCountListener = (taskId: string, count: number) => void;

const promptHeldCountListeners = new Set<PromptHeldCountListener>();
const publishedPromptHeldCounts = new Map<string, number>();

export function onPromptHeldAgentMessageCount(listener: PromptHeldCountListener): () => void {
	promptHeldCountListeners.add(listener);
	return () => promptHeldCountListeners.delete(listener);
}

/** Every task with messages waiting behind a prompt, for a view that just opened. */
export function promptHeldAgentMessageCounts(): Record<string, number> {
	return Object.fromEntries(publishedPromptHeldCounts);
}

function publishPromptHeldCount(taskId: string | undefined): void {
	if (!taskId) return;
	const count = promptHeldAgentMessageCount(taskId);
	if ((publishedPromptHeldCounts.get(taskId) ?? 0) === count) return;
	if (count === 0) publishedPromptHeldCounts.delete(taskId);
	else publishedPromptHeldCounts.set(taskId, count);
	for (const listener of promptHeldCountListeners) {
		try {
			listener(taskId, count);
		} catch (err) {
			log.warn("held message count listener failed", { taskId: taskId.slice(0, 8), error: String(err) });
		}
	}
}

/**
 * The last prompt in a pane closed: its waiting messages go out one quiet window from
 * now, so the user sees his answer land before anything else is typed.
 */
agentPromptLedger.onPromptClosed((taskId, paneId) => {
	const now = Date.now();
	for (const [key, hold] of holds) {
		if (!hold.promptHeld || hold.stranded || taskOfKey(key) !== taskId || paneOfKey(key) !== paneId) continue;
		const delay = rearm(key, hold, now);
		log.info("prompt closed; held agent messages go out after the quiet window", { ...hold.context, delayMs: String(delay) });
	}
});

/**
 * The user says the agent shows no prompt ("send now" on the waiting badge): forget the
 * open prompts of every pane holding this task's messages, and deliver them now.
 * Returns how many messages were released.
 */
export function sendHeldAgentMessagesNow(taskId: string): number {
	let released = 0;
	for (const [key, hold] of [...holds]) {
		if (!hold.promptHeld || hold.stranded || taskOfKey(key) !== taskId) continue;
		agentPromptLedger.closePane(taskId, paneOfKey(key));
		released += messageCount(hold.deliveries);
		log.info("held agent messages sent by the user's send-now", hold.context);
		void release(key, hold);
	}
	return released;
}

/** Take out every message whose `verify` refuses this pane now, and say so unless it was withdrawn. */
async function dropUnverified(hold: Hold): Promise<void> {
	const kept: HeldDelivery[] = [];
	for (const delivery of hold.deliveries) {
		let refusal: string | null = null;
		try {
			refusal = delivery.verify ? await delivery.verify() : null;
		} catch (err) {
			refusal = `the addressed agent could not be verified (${String(err)})`;
		}
		if (refusal === null) {
			kept.push(delivery);
			continue;
		}
		if (refusal === HELD_MESSAGE_WITHDRAWN) {
			log.info("held agent message withdrawn before it was typed", hold.context);
			continue;
		}
		log.warn("held agent message dropped: its agent is not the one in this pane", { ...hold.context, why: refusal });
		report(hold, { kind: "dropped", messages: 1, why: refusal });
		announce("lost", hold, [delivery]);
	}
	hold.deliveries = kept;
}

/** Undo every batch among `steps`, which the pane refused before one byte of them was typed. */
async function discardUntyped(hold: Hold, steps: readonly HeldDelivery[]): Promise<void> {
	for (const step of steps) {
		if (!step.discard) continue;
		try {
			await step.discard();
		} catch (err) {
			log.warn("held message batch could not be discarded", { ...hold.context, path: step.path ?? "", error: String(err) });
		}
	}
}

/** Text is in the box and dev3 may not press Enter on it: park the turn and say so. */
function strand(key: string, hold: Hold, landedSteps: HeldDelivery[], rest: HeldDelivery[], why: string): void {
	log.warn("held agent message turn stranded: text landed, dev3 will not press Enter", {
		...hold.context,
		why,
		waiting: String(rest.length),
	});
	requeue(key, hold, rest, { stranded: landedSteps, modeDeferred: true });
	report(hold, { kind: "stranded", waiting: rest.length });
}

/**
 * Whether this pane's input box holds dev3 text that was never submitted. A direct
 * prompt must not be typed there: its Enter would submit that text and any draft behind it.
 */
/** Whether this exact text already waits for the pane, so a repeated click queues no second copy. */
export function agentMessageAlreadyHeld(key: string, text: string): boolean {
	const hold = holds.get(key);
	return hold !== undefined && unfold(hold.deliveries).some((delivery) => delivery.text === text);
}

export function hasStrandedAgentMessage(key: string): boolean {
	return holds.get(key)?.stranded != null;
}

/** How many panes are holding a message right now (tests and diagnostics). */
export function pendingAgentMessageHoldCount(): number {
	return holds.size;
}

/** Drop every held message and the typing clocks without delivering anything (tests). */
export function resetAgentMessageHolds(): void {
	for (const hold of holds.values()) if (hold.timer) clearTimeout(hold.timer);
	holds.clear();
	publishedPromptHeldCounts.clear();
	for (const pending of pendingHookClaims.values()) clearTimeout(pending.timer);
	pendingHookClaims.clear();
	lastHumanInputAt.clear();
	releasing.clear();
	claimed.clear();
}
