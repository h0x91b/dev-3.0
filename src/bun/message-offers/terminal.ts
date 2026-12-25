/**
 * Types an inline task button's text into a task's main terminal agent and presses Enter, on the user's click: an agent
 * takes typed text as its user's own words. Everything known to make keys unsafe is asked first, and again before the Enter; a check
 * and a key are still two steps, a risk the user accepted (`decisions/2026/12/22/type-offers-into-unconnected-terminals.md`).
 */
import type { OfferNotSentReason } from "../../shared/message-offers";
import { AGENT_MESSAGE_HOLD_HUMAN_IDLE_MS } from "../../shared/agent-message-hold-timing";
import { PANE_INPUT_LIMITS, type PaneInputOutcome, type PaneInputStage, utf8Length } from "../../shared/pane-input";
import { readTerminalInputBox, type TerminalInputBox } from "../../shared/terminal-input-box";
import type { ScheduledMessageAuthor, Task } from "../../shared/types";
import { refreshClaudeHooksForTask } from "../agent-hooks-refresh";
import { agentMessageHoldKey, hasStrandedAgentMessage, humanTypedSince, withPaneToType } from "../agent-message-hold";
import { addressedAgentRefusal, resolveMainAgentTarget } from "../agent-message-target";
import { AGENT_PROMPT_ENTER_DELAY_MS, scheduleQueuedPromptSteer } from "../agent-prompt";
import { agentPromptLedger } from "../agent-prompt-ledger";
import { openNativePaneForInput } from "../agent-prompt-native";
import { createLogger } from "../logger";
import { deliverPaneInput, newPaneInputDeliveryId, pinTaskPane } from "../pane-input";
import { taskTerminalBackendIdentity } from "../task-terminal-backend";
import { DEFAULT_TMUX_SOCKET, tmux } from "../tmux";

const log = createLogger("message-offers");

/** `typed`: text and Enter were accepted. `unsubmitted`: the text is in, dev3 withheld or lost the Enter. */
export type TypedOutcome = { kind: "typed" } | { kind: "unsubmitted" } | { kind: "unknown" } | { kind: "not-sent"; reason: OfferNotSentReason };

/** Windows gives dev3 no way to prove an agent, not a shell, reads the pane. */
export const canTypeIntoTerminals = (): boolean => process.platform !== "win32";

/** The task's main terminal agent as it is now, or null when it cannot be proven. */
export async function mainTerminalAgent(task: Task): Promise<ScheduledMessageAuthor | null> {
	try {
		const target = await resolveMainAgentTarget(task);
		return target.ok ? target.author : null;
	} catch (error) {
		log.warn("Could not identify a task's terminal agent", { taskId: task.id.slice(0, 8), error: String(error) });
		return null;
	}
}

const notSent = (reason: OfferNotSentReason): TypedOutcome => ({ kind: "not-sent", reason });

export async function typeIntoTerminal({ task, text, bound, refusal }: {
	task: Task;
	text: string;
	/** The agent the user was shown; without it, whoever is the main agent now. */
	bound: ScheduledMessageAuthor | null;
	/** The last look at the recipient, asked as the text is about to leave: why it may not, or null. */
	refusal: () => Promise<OfferNotSentReason | null>;
}): Promise<TypedOutcome> {
	if (!canTypeIntoTerminals()) return notSent("terminal");
	// Its hook reports the submission. Not noted as dev3's own prompt: these are the user's words.
	await refreshClaudeHooksForTask(task);
	const agent = bound ?? (await mainTerminalAgent(task));
	if (!agent) return notSent("no-agent");
	const native = taskTerminalBackendIdentity(task) === "native";
	const { paneId } = agent;
	const key = agentMessageHoldKey(native ? "native" : "tmux", task.id, paneId);
	const typed = await withPaneToType(key, () => typeInPane(task, agent, text, native, refusal));
	return typed ?? notSent(hasStrandedAgentMessage(key) ? "draft" : "busy");
}

async function typeInPane(task: Task, agent: ScheduledMessageAuthor, text: string, native: boolean, refusal: () => Promise<OfferNotSentReason | null>): Promise<TypedOutcome> {
	const { paneId } = agent;
	const promptOpen = () => agentPromptLedger.isPromptOpen(task.id, paneId);
	if (native && !(await openNativePaneForInput(task, paneId))) return notSent("terminal");
	const pin = await pinTaskPane(task, paneId);
	if (!pin.ok) return notSent(pin.reason === "backend-failure" ? "terminal" : "no-agent");
	const { incarnation } = pin;
	const press = (stages: PaneInputStage[]) => deliverPaneInput(task, { deliveryId: newPaneInputDeliveryId("offer"), attempt: 1, incarnation, stages });

	const box = await inputBox(task, paneId, native);
	if (box === "prompt") return notSent("prompt");
	if (box === "draft") return notSent("draft");
	const refused = await refusal();
	if (refused) return notSent(refused);
	if ((await addressedAgentRefusal(task, agent, paneId)) !== null) return notSent("no-agent");
	if (promptOpen()) return notSent("prompt");
	// An empty box may still be one the user is about to fill.
	if (humanTypedSince(task.id, Date.now() - AGENT_MESSAGE_HOLD_HUMAN_IDLE_MS)) return notSent("draft");
	// Where the box cannot be read, keys after the last Enter are the only trace of a draft.
	if (box === "unknown" && humanTypedSince(task.id, 0)) return notSent("draft");

	const startedAt = Date.now();
	const put = await press(textStages(text));
	if (put.status === "not-started") {
		log.info("An inline task button's text did not reach its terminal", { taskId: task.id.slice(0, 8), reason: put.reason, detail: put.detail });
		return notSent(put.reason === "pane-in-mode" ? "scrolled" : put.reason === "pane-absent" || put.reason === "pane-dead" || put.reason === "incarnation-changed" ? "no-agent" : "terminal");
	}
	if (!accepted(put)) return { kind: "unknown" };
	await new Promise((resolve) => setTimeout(resolve, AGENT_PROMPT_ENTER_DELAY_MS));

	// An Enter now would answer a menu, submit keys the user just added, or run the text in the shell an agent left.
	if ((await inputBox(task, paneId, native)) === "prompt") return { kind: "unsubmitted" };
	if ((await addressedAgentRefusal(task, agent, paneId)) !== null) return { kind: "unsubmitted" };
	if (promptOpen() || humanTypedSince(task.id, startedAt)) return { kind: "unsubmitted" };
	const enter: PaneInputStage[] = [{ steps: [{ kind: "key", key: "enter" }] }];
	const submit = await press(enter);
	if (submit.status === "not-started") return { kind: "unsubmitted" };
	if (!accepted(submit)) return { kind: "unknown" };
	scheduleQueuedPromptSteer(task, paneId, () => press(enter));
	return { kind: "typed" };
}

/** A native host never acknowledges input: written whole is the best it can say. */
const accepted = (outcome: PaneInputOutcome): boolean => outcome.status === "delivered" || (outcome.status === "indeterminate" && outcome.reason === "unacknowledged");

/** Only tmux can show its screen. A failed read says nothing. */
async function inputBox(task: Task, paneId: string, native: boolean): Promise<TerminalInputBox> {
	if (native) return "unknown";
	try {
		return readTerminalInputBox(await tmux.capturePane({ target: paneId, escapes: true, socket: task.tmuxSocket ?? DEFAULT_TMUX_SOCKET }));
	} catch {
		return "unknown";
	}
}

/** One paste, or two when the text is over what one may carry; never cut inside a character. */
export function textStages(text: string): PaneInputStage[] {
	const parts = [""];
	let bytes = 0;
	for (const char of text) {
		const size = utf8Length(char);
		if (bytes + size > PANE_INPUT_LIMITS.maxStageBytes) {
			parts.push("");
			bytes = 0;
		}
		parts[parts.length - 1] += char;
		bytes += size;
	}
	return parts.map((part) => ({ steps: [{ kind: "text", text: part }] }));
}
