/**
 * What happens when the user quits (decisions/2026/12/27/quit-asks-while-agents-work.md): dev3 quits at once when
 * nothing works, else a window asks. A quit that waits goes through the restart gate, as an update does.
 */
import { harnessConversationKey } from "../shared/harness-chats";
import type { QuitWork } from "../shared/restart-wait";
import { createLogger } from "./logger";
import { armQuitDialogWatchdog, markQuitConfirmed } from "./quit-manager";
import { type CutCommands, type RestartGate, restartGate, restartWhenIdle } from "./restart-gate";

const log = createLogger("quit-request");

/** Counting reads every board: a slow disk must not hold up a quit. */
const COUNT_TIMEOUT_MS = 2_000;
/** How long a logout or shutdown waits for chats to end their step; macOS and `dev3-session-end.m` allow a little more. */
export const SESSION_END_PARK_MS = 3_000;

export async function quitWork(): Promise<QuitWork> {
	// Lazy: both modules load most of the host, and this one is loaded with the quit gate.
	const [{ chatSubagents, restartCommands }, { workingTerminalAgents }] = await Promise.all([import("./rpc-handlers/harness-conversation"), import("./rpc-handlers/settings-config")]);
	const chats = restartGate.agentsAtWork().map((chat) => ({ ...chat, subagents: chatSubagents(harnessConversationKey(chat.taskId, chat.chatId)) }));
	return { chats, ...restartCommands(), starts: restartGate.starts(), terminalAgents: await workingTerminalAgents({ besidesStarts: true }) };
}

export interface QuitRequest {
	quit: () => void;
	/** Shows the dialog in a window, which acknowledges it. */
	ask: () => void;
	/** Without an acknowledgement by then dev3 quits: a hung window must not keep it alive. */
	ackTimeoutMs: number;
	work?: () => Promise<QuitWork>;
	gate?: RestartGate;
}

export async function requestQuit({ quit, ask, ackTimeoutMs, work = quitWork, gate = restartGate }: QuitRequest): Promise<void> {
	const quitNow = () => {
		markQuitConfirmed();
		quit();
	};
	armQuitDialogWatchdog(() => {
		log.warn("No window showed the quit dialog - quitting without confirmation", { timeoutMs: ackTimeoutMs });
		quitNow();
	}, ackTimeoutMs);
	const { phase } = gate.state();
	// Under way already, so there is nothing left to choose.
	if (phase === "restarting") return quitNow();
	// One already waits, perhaps only for unsent text: the dialog offers to quit now or to call it off.
	if (phase === "waiting") return ask();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const counted = await Promise.race([
		work().catch((error) => {
			log.warn("Could not count what works", { error: String(error) });
			return null;
		}),
		new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), COUNT_TIMEOUT_MS); }),
	]);
	clearTimeout(timer);
	if (counted ? counted.chats.length || counted.starts.length || counted.terminalAgents || counted.commands.length : gate.chats().length || gate.starts().length) ask();
	else quitNow();
}

/** Quits once the background commands are done and every chat ended its current step; the chats go on at the next start. */
export async function quitWhenIdle(quit: () => void, gate: RestartGate = restartGate, options: { cutCommands?: CutCommands } = {}): Promise<{ waiting: number; drafts: number }> {
	const outcome = await restartWhenIdle("quit", async () => {
		markQuitConfirmed();
		quit();
		return { restarting: true };
	}, gate, options);
	return "waiting" in outcome ? { waiting: outcome.waiting, drafts: outcome.drafts } : { waiting: 0, drafts: 0 };
}

/** The computer logs out or shuts down: chats get a few seconds to end their step, then dev3 quits whatever they do. */
export function quitForSessionEnd(quit: () => void, gate: RestartGate = restartGate): void {
	log.info("The session ends: quitting without asking", { working: gate.chats().length });
	markQuitConfirmed();
	setTimeout(quit, SESSION_END_PARK_MS);
	void quitWhenIdle(quit, gate, { cutCommands: "all" }).catch((error) => log.warn("Could not pause the chats for the end of the session", { error: String(error) }));
}
