/**
 * Agent-pane discovery and prompt delivery for the NATIVE terminal backend —
 * the counterpart of the tmux logic in {@link ./agent-prompt}.
 *
 * Three things make this different from tmux, and they are the whole reason the
 * module exists:
 *
 *  - **Discovery is structural, not heuristic.** The agent always runs in the
 *    coordinator's first pane: `startNativeTaskPanes` launches the agent wrapper
 *    there, and every later split is a plain shell (`nativePaneAction` never
 *    passes a launch spec). `createSplitTree` names that pane deterministically
 *    and `recover()` drops dead panes out of the tree, so "`pane-1` is in the
 *    pane set and alive" IS "the agent is running". No focus tracking, no
 *    command sniffing.
 *  - **A binding is not permission to write.** The host grants the writer lease
 *    to ONE client across all dev3 app processes and silently drops an
 *    observer's input, so ownership is resolved from the host itself
 *    (`resolvePaneOwner`, decision 191) before anything is typed.
 *  - **The delivery travels, not the bytes.** When another app process owns the
 *    lease, the whole delivery is forwarded to it over the socket the CLI
 *    already speaks and performed there exactly once. The forwarding process
 *    never also writes, and the owner-side entry point never forwards again, so
 *    there is no hop loop and no double submit.
 *
 * Never touches tmux, and never falls back to it: an unresolvable or unproven
 * target is an honest "no live agent session".
 *
 * A write here can never be PROVEN: `NativeTaskTerminal.write` is void and the host
 * cannot acknowledge input yet (decision 201). So the best answer this module has is
 * `unconfirmed` — it reports that instead of the optimistic "delivered" it used to.
 * A `dev3 message` answers `held` instead, because nothing has been written at all.
 */

import type { Task } from "../shared/types";
import { utf8Length } from "../shared/pane-input";
import { NATIVE_FIRST_PANE_ID } from "../shared/split-tree";
import { AGENT_PROMPT_HELD_BY_PEER, type AgentPromptDelivery, agentPromptHeld } from "../shared/agent-prompt-delivery";
import { AGENT_MESSAGE_HOLD_IDLE_MS } from "../shared/agent-message-hold-timing";
import { scheduleAgentPromptSubmit, scheduleQueuedPromptSteer } from "./agent-prompt";
import { agentMessageHeldBehindPrompt, agentMessageHoldKey, holdAgentMessage, type HeldMessageBatch } from "./agent-message-hold";
import { noteDev3TypedPrompt, retractDev3TypedPrompt } from "./agent-typed-prompt-claims";
import { createLogger } from "./logger";
import { forwardToOwner, resolvePaneOwner } from "./native-pane-owner";
import type { NativeTaskTerminal } from "./native-task-terminal";
import { inspectNativeTaskPane, nativeTaskPanesState } from "./native-task-panes";
import { ensureNativePanePtySession, nativePaneTerminal, reattachNativeTaskSession } from "./pty-server";

const log = createLogger("agent-prompt-native");

/** Carriage return — what a native PTY needs as the discrete "submit" keypress. */
const SUBMIT_KEY = "\r";

/**
 * Internal CLI-socket method that performs one prompt delivery inside the app
 * process holding the pane's writer lease. Owner-side only: its handler calls
 * {@link deliverNativePromptAsOwner}, which never forwards, so a delivery can
 * never bounce between two processes.
 */
export const NATIVE_PROMPT_DELIVERY_METHOD = "_native.deliverPrompt";

/** Params of {@link NATIVE_PROMPT_DELIVERY_METHOD} — a whole delivery, already resolved. */
export interface NativePromptDeliveryParams {
	taskId: string;
	paneId: string;
	/** Final text, envelope-wrapping already applied by the sender. */
	text: string;
	/**
	 * Whether the WHOLE message waits for the traffic into this pane to go quiet.
	 * Travels on the wire because the holding has to happen in the process that owns
	 * the pane's writer lease — the only one that can type at all. An older dev3
	 * process forwarding to us sends no such field, so its message is typed and
	 * submitted at once, exactly as that version intended.
	 */
	hold?: boolean;
}

/**
 * The task's live agent pane id, or null when no agent is running. Extra
 * shell-only splits never qualify, and a pane set that outlived its agent pane
 * (shells still open, `pane-1` gone) correctly resolves to null. Reads the
 * coordinator from disk, so it answers the same in every app process.
 */
export async function resolveNativeAgentPane(taskId: string): Promise<string | null> {
	const state = await nativeTaskPanesState(taskId);
	if (!state) return null;
	const agentPane = state.panes.find((pane) => pane.paneId === NATIVE_FIRST_PANE_ID);
	return agentPane?.alive ? agentPane.paneId : null;
}

/**
 * Perform one delivery through a terminal this process may write to.
 *
 * A hand-off types the prompt and submits it 800 ms later — one paste, one CR. A
 * `dev3 message` writes nothing at all yet: text and CR both wait for the pane to go
 * quiet, so neither can land in the middle of the user's own line. Every write goes
 * through the same bound terminal, and a native write is never provable — so the
 * answers are only "written, unacknowledged" and "held".
 */
/**
 * The native counterpart of the tmux batch: one file, one pointer, one receipt. Only
 * a process that knows the whole task can write it; an owner-routed delivery knows
 * only the task id, so its backlog keeps one turn per read.
 */
function nativeBatch(terminal: NativeTaskTerminal, task: Task): (texts: string[]) => Promise<HeldMessageBatch | null> {
	return async (texts) => {
		const { discardHeldMessageBatch, spillHeldMessageBatch } = await import("./agent-message-spill");
		const spilled = await spillHeldMessageBatch(task, texts);
		if (!spilled) return null;
		noteDev3TypedPrompt(task.id, spilled.pointer);
		return {
			text: spilled.pointer,
			bytes: utf8Length(spilled.pointer),
			path: spilled.path,
			discard: async () => {
				retractDev3TypedPrompt(task.id, spilled.pointer);
				await discardHeldMessageBatch(spilled.path);
			},
			deliver: (separator) => {
				terminal.write(`${separator}${spilled.pointer}`);
				return "landed";
			},
		};
	};
}

function submitNative(terminal: NativeTaskTerminal, paneId: string, task?: Task): void {
	terminal.write(SUBMIT_KEY);
	if (task) scheduleQueuedPromptSteer(task, paneId, () => terminal.write(SUBMIT_KEY));
}

/**
 * Whether the native pane still exists, from observation only. Proven absent or dead is
 * gone; anything unprovable counts as alive, so a failed read never drops messages.
 */
export async function nativePaneStillThere(taskId: string, paneId: string): Promise<boolean> {
	const seen = await inspectNativeTaskPane(taskId, paneId);
	if (seen.kind === "coordinator-absent" || seen.kind === "pane-absent") return false;
	return !(seen.kind === "observed" && seen.ownership === "dead");
}

function performNativeDelivery(
	terminal: NativeTaskTerminal,
	taskId: string,
	paneId: string,
	prompt: string,
	hold: boolean,
	task?: Task,
	verify?: () => Promise<string | null>,
	landed?: () => void,
): AgentPromptDelivery {
	if (!hold) {
		terminal.write(prompt);
		scheduleAgentPromptSubmit(() => submitNative(terminal, paneId, task), { paneId });
		return wroteUnconfirmed();
	}
	const holdKey = agentMessageHoldKey("native", taskId, paneId);
	const delayMs = holdAgentMessage(
		holdKey,
		{
			// Native never strands a turn (every write counts as landed); the probe is for a
			// pane that died while a prompt kept its messages waiting.
			text: prompt,
			alive: () => nativePaneStillThere(taskId, paneId),
			deliver: (separator) => {
				terminal.write(`${separator}${prompt}`);
				// A native write cannot be acknowledged, so "it landed" is the best answer
				// there is — the same assumption the held CR has always been sent on.
				return "landed";
			},
			// The native arm folds its trailer into `prompt` before it gets here, so this
			// is the whole cost of the message; the burst cap applies the same way.
			bytes: utf8Length(prompt),
			...(task ? { batch: nativeBatch(terminal, task) } : {}),
			...(verify ? { verify } : {}),
			...(landed ? { landed } : {}),
			// The same gap a hand-off leaves: a CR written straight after the last paste
			// is read as part of it, and the burst never gets submitted.
			submit: () => {
				scheduleAgentPromptSubmit(() => submitNative(terminal, paneId, task), { paneId });
				return "landed";
			},
		},
		{ taskId: taskId.slice(0, 8), paneId },
	);
	return { ...agentPromptHeld(delayMs, agentMessageHeldBehindPrompt(holdKey)), paneId };
}

/**
 * This process's binding for `paneId`, binding it on demand when there is none —
 * the app restarted, or this is simply not the process that launched the task.
 * Never spawns: both helpers only rediscover an already-running host.
 */
async function bindPane(task: Task, paneId: string): Promise<NativeTaskTerminal | null> {
	const existing = nativePaneTerminal(task.id, paneId);
	if (existing) return existing;
	if (!task.worktreePath) return null;

	try {
		if (paneId === NATIVE_FIRST_PANE_ID) {
			await reattachNativeTaskSession(task.id, task.projectId, task.worktreePath);
		} else {
			const state = await nativeTaskPanesState(task.id);
			const pane = state?.panes.find((p) => p.paneId === paneId && p.alive);
			if (!pane) return null;
			await ensureNativePanePtySession(task.id, paneId, pane.sessionId, task.projectId, task.worktreePath);
		}
	} catch (err) {
		log.warn("Binding the native pane before prompt delivery failed", {
			taskId: task.id.slice(0, 8),
			paneId,
			error: String(err),
		});
		return null;
	}
	return nativePaneTerminal(task.id, paneId);
}

/**
 * Make a native pane writable for `deliverPaneInput`, which neither binds nor claims: a user's click may do both.
 * A lease another dev3 process holds stays there; the program is forwarded to it.
 */
export async function openNativePaneForInput(task: Task, paneId: string): Promise<boolean> {
	const terminal = await bindPane(task, paneId);
	if (!terminal) return false;
	const owner = await resolvePaneOwner(terminal);
	if (owner.kind === "vacant") return (await terminal.claimHostWriter()) === "writer";
	return owner.kind === "local" || owner.kind === "peer";
}

/**
 * Perform a delivery in THIS process, which must hold the writer lease.
 *
 * The owner-side half of the forwarding hop, and deliberately a dead end: it
 * resolves no owner and forwards nothing, so a stale answer can never make two
 * processes bounce one message back and forth. Returns false when the lease is
 * not (or no longer) ours — the sender then reports an undelivered message
 * rather than a phantom success.
 */
export async function deliverNativePromptAsOwner(params: NativePromptDeliveryParams): Promise<boolean> {
	// The sender's process already holds a receipt for this text, but the pane's
	// prompt-submit hook reaches whichever process owns the task's CLI socket —
	// which, on a forwarded delivery, may be this one. A receipt on both sides is
	// what keeps a forwarded peer message from being recorded as the user.
	noteDev3TypedPrompt(params.taskId, params.text);
	const terminal = nativePaneTerminal(params.taskId, params.paneId);
	if (!terminal) return false;
	if (terminal.hostRole() !== "writer") {
		// The lease may have fallen vacant between the sender resolving us and this
		// call landing; claiming is safe because the host refuses while it is held.
		if ((await terminal.claimHostWriter()) !== "writer") {
			log.warn("Owner-routed delivery arrived without the writer lease", {
				taskId: params.taskId.slice(0, 8),
				paneId: params.paneId,
			});
			return false;
		}
	}
	performNativeDelivery(terminal, params.taskId, params.paneId, params.text, params.hold === true);
	return true;
}

/** Nothing was sent, and it is proven — the caller may report a failure and may re-send. */
function notDelivered(reason: string, detail: string): AgentPromptDelivery {
	return { status: "not-delivered", reason, detail };
}

/** The best answer a write into a native PTY has: the bytes went out, unacknowledged. */
function wroteUnconfirmed(): AgentPromptDelivery {
	return {
		status: "unconfirmed",
		reason: "unacknowledged",
		detail: "the text was written to the native pane, whose host cannot acknowledge input yet",
	};
}

/**
 * Type `prompt` into one native pane, wherever its writer lease lives.
 *
 * The best case is `unconfirmed`, never `delivered`: the write itself is unprovable.
 * Every other answer is `not-delivered` and proven — no owner, no binding, or a lease
 * that moved — so a caller can tell "nothing happened" from "cannot say".
 */
export async function sendPromptToNativePane(
	task: Task,
	paneId: string,
	prompt: string,
	opts: {
		hold?: boolean;
		verify?: () => Promise<string | null>;
		/** The caller's check must run at release, which a forwarded delivery cannot do: refuse a peer-owned pane. */
		localRelease?: boolean;
		/** Called once a held text was typed here. A peer-owned pane never calls it. */
		landed?: () => void;
	} = {},
): Promise<AgentPromptDelivery> {
	const hold = opts.hold === true;
	const terminal = await bindPane(task, paneId);
	if (!terminal) return notDelivered("pane-absent", `no live native pane ${paneId} to bind`);

	const owner = await resolvePaneOwner(terminal);
	const context = { taskId: task.id.slice(0, 8), paneId, owner: owner.kind };

	switch (owner.kind) {
		case "local":
			return performNativeDelivery(terminal, task.id, paneId, prompt, hold, task, opts.verify, opts.landed);

		case "vacant": {
			// Nobody is typing — take the lease and deliver here.
			if ((await terminal.claimHostWriter()) === "writer") {
				return performNativeDelivery(terminal, task.id, paneId, prompt, hold, task, opts.verify, opts.landed);
			}
			log.info("Writer lease was taken while claiming it; not delivering", context);
			return notDelivered("read-only", "another process took the pane's writer lease while claiming it");
		}

		case "peer": {
			if (opts.localRelease) {
				log.info("Not forwarding a delivery that must be checked again at release", { ...context, ownerPid: owner.pid });
				return notDelivered("read-only", `another dev3 process (pid ${owner.pid}) owns this pane, so the message could not be re-checked when it lands`);
			}
			// The owner holds it without our closures, so a bound agent is checked
			// here, right before the hand-over, and not again at release.
			const refused = opts.verify ? await opts.verify() : null;
			if (refused) return notDelivered("pane-absent", refused);
			// Forward the WHOLE delivery, never the bytes, and never write locally
			// as well — that is what keeps it exactly once.
			const params: NativePromptDeliveryParams = { taskId: task.id, paneId, text: prompt, hold };
			try {
				const delivered = await forwardToOwner<{ delivered: boolean }>(
					owner,
					NATIVE_PROMPT_DELIVERY_METHOD,
					params as unknown as Record<string, unknown>,
				);
				log.info("Prompt delivery routed to the owning app process", { ...context, ownerPid: owner.pid });
				// The wire stays a boolean: it answers "did the owner take the delivery",
				// which is as much as the owner itself can know — never "delivered". A held
				// message is running its clock over there, so the wait we promise is the
				// full window rather than the owner's own remaining headroom.
				if (delivered?.delivered !== true) {
					return notDelivered("read-only", `the owning app process (pid ${owner.pid}) did not hold the lease`);
				}
				return hold ? { ...agentPromptHeld(AGENT_MESSAGE_HOLD_IDLE_MS), reason: AGENT_PROMPT_HELD_BY_PEER } : wroteUnconfirmed();
			} catch (err) {
				log.warn("Forwarding the prompt to the owning app process failed", {
					...context,
					ownerPid: owner.pid,
					error: String(err),
				});
				// The request left this process, so its fate is genuinely unknown — the owner
				// may have written before the reply was lost.
				return {
					status: "unconfirmed",
					reason: "owner-unreachable",
					detail: `forwarding to owner ${owner.pid} failed: ${String(err)}`,
				};
			}
		}

		case "unknown":
		case "gone":
		default:
			// The host cannot name an owner, so a write here would be dropped
			// silently. Report it as undelivered rather than guess.
			log.info("No provable writer for this native pane", context);
			return notDelivered("owner-unknown", "the host cannot name a writer for this pane");
	}
}

/** Deliver `prompt` to the task's live native agent pane. */
export async function sendPromptToNativeAgentPane(
	task: Task,
	prompt: string,
	opts: { hold?: boolean } = {},
): Promise<AgentPromptDelivery> {
	const paneId = await resolveNativeAgentPane(task.id);
	if (!paneId) {
		log.info("No live native agent pane for this task", { taskId: task.id.slice(0, 8) });
		return notDelivered("pane-absent", "the task has no live native agent pane");
	}
	return sendPromptToNativePane(task, paneId, prompt, opts);
}
