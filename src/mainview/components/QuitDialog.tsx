import { useEffect, useRef, useState } from "react";
import { harnessConversationKey } from "../../shared/harness-chats";
import type { QuitWork } from "../../shared/restart-wait";
import { getTaskTitle, taskSeqLabel, type Project, type Task } from "../../shared/types";
import { useUnsentDraftSpots } from "../harness/unsent-drafts";
import { useEscapeKey } from "../hooks/useEscapeKey";
import { useRestartWait } from "../hooks/useRestartWait";
import { useT } from "../i18n";
import { api } from "../rpc";
import { useProjectPrivacy } from "../sensitive-projects";
import { toast } from "../toast";
import { useFocusTrap } from "../utils/useFocusTrap";
import { useBlockerTasks } from "./RestartBlockerList";
import { useQuitWait } from "./QuitWaitChip";

const POLL_MS = 2_000;
const SHOWN_CHATS = 6;

const secondary = "whitespace-nowrap px-4 py-2 text-sm font-medium secondary-lift rounded-lg text-fg border transition-colors";

export interface QuitDialogProps {
	tasks: Task[];
	projects: Project[];
	onClose: () => void;
}

/** Asks before dev3 quits while agents work, or, once a quit waits, offers to stop waiting or to call it off. */
export default function QuitDialog({ tasks, projects, onClose }: QuitDialogProps) {
	const t = useT();
	const { maskClass } = useProjectPrivacy();
	const trapRef = useFocusTrap<HTMLDivElement>();
	const mainRef = useRef<HTMLButtonElement>(null);
	const [work, setWork] = useState<QuitWork | null>(null);
	const [busy, setBusy] = useState(false);
	const wait = useRestartWait();
	const quitWait = useQuitWait();
	const unsentChats = new Set(useUnsentDraftSpots().map(({ chatKey }) => chatKey)).size;
	useEscapeKey(onClose);

	useEffect(() => {
		let gone = false;
		const read = () => api.request.getQuitWork()
			.then((next) => { if (!gone) setWork(next); })
			// The buttons work without the list.
			.catch((err) => console.warn("[quit] could not read what works", err));
		void read();
		const id = setInterval(read, POLL_MS);
		return () => {
			gone = true;
			clearInterval(id);
		};
	}, []);

	useEffect(() => mainRef.current?.focus(), [work === null]);

	const chats = quitWait ? wait.chats.map((chat) => ({ ...chat, ...(work?.chats.find((each) => each.taskId === chat.taskId && each.chatId === chat.chatId) ?? { subagents: 0, commands: 0 }) })) : work?.chats ?? [];
	const starts = work?.starts ?? [];
	const find = useBlockerTasks([...chats, ...starts], tasks);
	const subagents = chats.reduce((sum, chat) => sum + chat.subagents, 0);
	const commands = chats.reduce((sum, chat) => sum + chat.commands, 0);
	const terminals = work?.terminalAgents ?? 0;

	async function quit(waits: boolean) {
		setBusy(true);
		try {
			await api.request.quitApp({ wait: waits });
			onClose();
		} catch (err) {
			setBusy(false);
			toast.error(t("quit.failed", { error: String(err) }), { source: "menu" });
		}
	}

	async function callOff() {
		onClose();
		const { cancelled } = await api.request.cancelPendingRestart();
		if (cancelled) toast.info(t("quit.cancelled"), { source: "menu" });
	}

	const canWait = chats.length + starts.length > 0;
	const rows = [...chats.map((chat) => ({ ...chat, starting: false })), ...starts.map((start) => ({ ...start, chatId: null, subagents: 0, commands: 0, starting: true }))];
	const intro = [
		quitWait ? quitWait.text : chats.length > 0 ? t.plural("quit.chats", chats.length) : work && !canWait && terminals === 0 ? t("quit.done") : null,
		starts.length > 0 && !quitWait ? t.plural("quit.starts", starts.length) : null,
		terminals > 0 ? t.plural("quit.terminals", terminals) : null,
	].filter(Boolean);
	const besides = [subagents > 0 && t("quit.subagentsNote"), commands > 0 && t("quit.commandsNote")].filter(Boolean);
	return (
		<div
			className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 glass-scrim"
			onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
		>
			<div
				ref={trapRef}
				role="dialog"
				aria-modal="true"
				aria-labelledby="quit-dialog-title"
				aria-describedby="quit-dialog-body"
				data-testid="quit-dialog"
				tabIndex={-1}
				className="glass-dialog border border-edge rounded-2xl shadow-2xl w-[32rem] max-w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto p-6 space-y-4 outline-none"
			>
				<h2 id="quit-dialog-title" className="text-fg text-lg font-semibold text-balance">{t(quitWait ? "quit.waitingTitle" : starts.length > 0 && chats.length === 0 && terminals === 0 ? "quit.titleStarts" : "quit.title")}</h2>
				<div id="quit-dialog-body" className="space-y-3 text-sm leading-relaxed">
					<p className="text-fg-2" role={quitWait || !canWait ? "status" : undefined}>{intro.join(" ")}</p>
					{rows.length > 0 && (
						<ul className="rounded-xl border border-edge bg-elevated divide-y divide-edge" data-testid="quit-chats">
							{rows.slice(0, SHOWN_CHATS).map((chat) => {
								const task = find(chat.taskId);
								const project = projects.find((each) => each.id === chat.projectId)?.name;
								const mask = maskClass(chat.projectId);
								const beside = [chat.starting && t("quit.starting"), chat.subagents && t.plural("quit.subagents", chat.subagents), chat.commands && t.plural("quit.commands", chat.commands)].filter(Boolean);
								return (
									<li key={harnessConversationKey(chat.taskId, chat.chatId)} className="px-3 py-2 min-w-0">
										<div className="flex items-baseline gap-1.5 min-w-0">
											{task && <span className="shrink-0 font-mono text-micro font-semibold text-accent">#{taskSeqLabel(task)}</span>}
											<span className={`min-w-0 truncate text-sm text-fg ${mask}`}>{task ? getTaskTitle(task) : task === null ? t("update.blockerGone") : "…"}</span>
										</div>
										<div className="flex min-w-0 gap-1 text-xs text-fg-3">
											{project && <span className={`min-w-0 truncate ${mask}`}>{project}</span>}
											{beside.length > 0 && <span className="shrink-0 tabular-nums">{project ? "· " : ""}{beside.join(" · ")}</span>}
										</div>
									</li>
								);
							})}
							{rows.length > SHOWN_CHATS && <li className="px-3 py-2 text-xs text-fg-3">{t.plural("quit.more", rows.length - SHOWN_CHATS)}</li>}
						</ul>
					)}
					{chats.length > 0 && !quitWait && <p className="text-fg-2">{t("quit.choiceNote")}</p>}
					{besides.length > 0 && <p className="text-fg-2">{besides.join(" ")}</p>}
					{unsentChats > 0 && <p className="text-danger" data-testid="quit-drafts">{t.plural("quit.draftsNote", unsentChats)}</p>}
				</div>
				<div className="flex flex-wrap items-center justify-end gap-2 pt-1">
					{quitWait ? (
						<>
							<button type="button" onClick={() => void callOff()} className={secondary}>{t("quit.cancelWait")}</button>
							<button type="button" disabled={busy} onClick={() => void quit(false)} className={secondary}>{t("quit.now")}</button>
							<button ref={mainRef} type="button" onClick={onClose} className="whitespace-nowrap px-4 py-2 text-sm font-medium rounded-lg bg-accent-fill text-white hover:bg-accent-fill-hover transition-colors">{t("quit.keepWaiting")}</button>
						</>
					) : (
						<>
							<button type="button" onClick={onClose} className="whitespace-nowrap px-4 py-2 text-sm rounded-lg text-fg-2 hover:text-fg hover:bg-overlay-hover transition-colors">{t("quit.cancel")}</button>
							{canWait && <button type="button" disabled={busy} onClick={() => void quit(false)} className={secondary}>{t("quit.now")}</button>}
							<button ref={mainRef} type="button" disabled={busy} onClick={() => void quit(canWait)} className="whitespace-nowrap px-4 py-2 text-sm font-medium rounded-lg bg-accent-fill text-white hover:bg-accent-fill-hover transition-colors disabled:opacity-50">{t(chats.length > 0 ? "quit.whenDone" : canWait ? "quit.whenStarted" : "quit.now")}</button>
						</>
					)}
				</div>
			</div>
		</div>
	);
}
