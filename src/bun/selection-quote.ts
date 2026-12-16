/**
 * Shift+select quotes the terminal selection into the agent's prompt (tmux backend).
 * See `decisions/2026/12/16/shift-select-quotes-into-agent-prompt.md`.
 */

import type { Task } from "../shared/types";
import { selectionQuoteLines, type SelectionQuoteResult } from "../shared/selection-quote";
import { resolveHandoffPane } from "./agent-prompt";
import { createLogger } from "./logger";
import { pinTaskPane } from "./pane-input";
import { taskTerminalBackendIdentity } from "./task-terminal-backend";
import { DEFAULT_TMUX_SOCKET, TMUX_AGENT_LIVE_OPTION, tmux } from "./tmux";

const log = createLogger("selection-quote");

/** Pastes per tmux command list, keeping one list far below tmux's 16 KiB command frame. */
const QUOTE_LINES_PER_SEND = 50;
const QUOTE_SEND_TIMEOUT_MS = 10_000;

/**
 * Paste `text` as a Markdown quote into the agent pane a hand-off would reach — the
 * agent the user last focused, never a shell split while an agent is live. Each line is
 * its own bracketed paste (see `selectionQuoteLines`), so nothing is submitted. The
 * pane is focused afterwards so the user types the comment straight under the quote.
 * When that pane's agent has exited, the task's other registered agent panes are tried.
 */
export async function quoteSelectionIntoAgentPane(task: Task, text: string): Promise<SelectionQuoteResult> {
	const lines = selectionQuoteLines(text);
	if (lines.length === 0) return { delivered: false, reason: "empty" };
	if (taskTerminalBackendIdentity(task) === "native") return { delivered: false, reason: "native-backend" };

	const resolved = await resolveHandoffPane(task);
	if (!resolved) return { delivered: false, reason: "no-agent-pane" };
	const registered = (task.sessionState?.panes ?? []).map((pane) => pane.paneId).filter((id): id is string => !!id);
	let refused = false;
	for (const paneId of [...new Set([resolved, ...registered])]) {
		const result = await quoteIntoPane(task, paneId, lines);
		// Only "nothing was typed here" moves on; a busy pane or a partial quote is the answer.
		if (result.delivered || (result.reason !== "not-an-agent" && result.reason !== "no-agent-pane")) return result;
		refused ||= result.reason === "not-an-agent";
	}
	return { delivered: false, reason: refused ? "not-an-agent" : "no-agent-pane" };
}

async function quoteIntoPane(task: Task, paneId: string, lines: string[]): Promise<SelectionQuoteResult> {
	const pin = await pinTaskPane(task, paneId);
	if (!pin.ok || pin.incarnation.backend !== "tmux") {
		log.info("selection quote: agent pane could not be pinned", { taskId: task.id.slice(0, 8), paneId });
		return { delivered: false, reason: "no-agent-pane" };
	}
	const { sessionName, serverToken } = pin.incarnation;
	const socket = task.tmuxSocket ?? DEFAULT_TMUX_SOCKET;
	let deliveredAny = false;
	try {
		for (let start = 0; start < lines.length; start += QUOTE_LINES_PER_SEND) {
			const send = () =>
				tmux.sendKeysGuarded({
					pane: paneId,
					serverToken,
					session: sessionName,
					socket,
					chunks: lines.slice(start, start + QUOTE_LINES_PER_SEND).map((literal) => ({ literal })),
					timeoutMs: QUOTE_SEND_TIMEOUT_MS,
					// tmux brackets a paste only for an app that asked, and no format says which did;
					// a shell that did not runs `> word …` as a redirect. So paste only while the
					// launch wrapper says its agent process is running in this very pane.
					requirePaneFlag: TMUX_AGENT_LIVE_OPTION,
				});
			let result = await send();
			// A scrolled-up pane keeps copy mode after the copy, and copy mode eats input. A pane
			// with no live agent is refused before that, so its copy mode is left alone.
			if (!result.sent && result.inMode && !result.refusedNoFlag) {
				await tmux.exitCopyMode(paneId, { socket, bestEffort: true });
				result = await send();
			}
			if (!result.sent) {
				if (deliveredAny) return { delivered: false, reason: "partial" };
				if (result.refusedNoFlag) return { delivered: false, reason: "not-an-agent" };
				return { delivered: false, reason: result.inMode ? "pane-busy" : "no-agent-pane" };
			}
			deliveredAny = true;
		}
	} catch (err) {
		log.warn("selection quote failed", { taskId: task.id.slice(0, 8), paneId, error: String(err) });
		return { delivered: false, reason: deliveredAny ? "partial" : "failed" };
	}

	await tmux.selectWindow(paneId, { socket, bestEffort: true });
	await tmux.selectPane(paneId, { socket, bestEffort: true });
	return { delivered: true, paneId };
}
