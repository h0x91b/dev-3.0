import { useEffect, useRef, useState } from "react";
import { harnessConversationKey } from "../../shared/harness-chats";
import type { QuitWork } from "../../shared/restart-wait";
import { getTaskTitle, taskSeqLabel, type Project, type Task } from "../../shared/types";
import { useUnsavedSpots } from "../harness/unsent-drafts";
import { useRestartWait } from "../hooks/useRestartWait";
import { useT } from "../i18n";
import { api } from "../rpc";
import { useProjectPrivacy } from "../sensitive-projects";
import { toast } from "../toast";
import { CutCommands, ExitDialog, primaryButton, quietButton, secondaryButton, usePolled } from "./CutCommands";
import { useBlockerTasks } from "./RestartBlockerList";
import { useQuitWait } from "./QuitWaitChip";

const SHOWN_CHATS = 6;

export interface QuitDialogProps {
	tasks: Task[];
	projects: Project[];
	onClose: () => void;
}

/** Asks before dev3 quits while agents work, or, once a quit waits, offers to stop waiting or to call it off. */
export default function QuitDialog({ tasks, projects, onClose }: QuitDialogProps) {
	const t = useT();
	const { maskClass } = useProjectPrivacy();
	const mainRef = useRef<HTMLButtonElement>(null);
	const { value: work, refresh } = usePolled<QuitWork>(true, async () => api.request.getQuitWork());
	const [unnamed, setUnnamed] = useState(false);
	const [busy, setBusy] = useState(false);
	const wait = useRestartWait();
	const quitWait = useQuitWait();
	const unsavedBoxes = new Set(useUnsavedSpots().map(({ chatKey }) => chatKey)).size;

	useEffect(() => mainRef.current?.focus(), [work === null]);

	const chats = quitWait ? wait.chats.map((chat) => ({ ...chat, ...(work?.chats.find((each) => each.taskId === chat.taskId && each.chatId === chat.chatId) ?? { subagents: 0 }) })) : work?.chats ?? [];
	const starts = work?.starts ?? [];
	const find = useBlockerTasks([...chats, ...starts], tasks);
	const subagents = chats.reduce((sum, chat) => sum + chat.subagents, 0);
	const commands = work?.commands.length ?? 0;
	/** Commands to lose are the whole question then; the chats at work go on by themselves. */
	const cuts = commands > 0 && !quitWait;
	const listsCommands = cuts || (!!quitWait && wait.commands > 0 && commands > 0);
	const terminals = work?.terminalAgents ?? 0;

	async function quit(waits: boolean) {
		setBusy(true);
		try {
			const outcome = await api.request.quitApp(waits || !work ? { wait: waits } : { wait: false, cutCommands: work.commands.map(({ id }) => id) });
			if (outcome?.unnamed) {
				await refresh();
				setUnnamed(true);
				setBusy(false);
				return;
			}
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

	const canWait = chats.length + starts.length + commands > 0;
	const rows = listsCommands ? [] : [...chats.map((chat) => ({ ...chat, starting: false })), ...starts.map((start) => ({ ...start, chatId: null, subagents: 0, starting: true }))];
	const intro = [
		quitWait ? quitWait.text : cuts ? t("quit.cutBody") : chats.length > 0 ? t.plural("quit.chats", chats.length) : work && !canWait && terminals === 0 ? t("quit.done") : null,
		starts.length > 0 && !quitWait ? t.plural("quit.starts", starts.length) : null,
		terminals > 0 ? t.plural("quit.terminals", terminals) : null,
	].filter(Boolean);
	return (
		<ExitDialog
			testId="quit-dialog"
			title={quitWait ? t("quit.waitingTitle") : cuts ? t.plural("quit.cutTitle", commands) : t(starts.length > 0 && chats.length === 0 && terminals === 0 ? "quit.titleStarts" : "quit.title")}
			onClose={onClose}
			buttons={quitWait ? (
				<>
					<button type="button" onClick={() => void callOff()} className={secondaryButton}>{t("quit.cancelWait")}</button>
					<button type="button" disabled={busy} onClick={() => void quit(false)} className={secondaryButton}>{t("quit.now")}</button>
					<button ref={mainRef} type="button" onClick={onClose} className={primaryButton}>{t("quit.keepWaiting")}</button>
				</>
			) : (
				<>
					<button type="button" onClick={onClose} className={quietButton}>{t("quit.cancel")}</button>
					{canWait && <button type="button" disabled={busy} onClick={() => void quit(false)} className={secondaryButton}>{t("quit.now")}</button>}
					<button ref={mainRef} type="button" disabled={busy} onClick={() => void quit(canWait)} className={primaryButton}>{t(cuts ? "quit.whenCommandsDone" : chats.length > 0 ? "quit.whenDone" : canWait ? "quit.whenStarted" : "quit.now")}</button>
				</>
			)}
		>
			<p className="text-fg-2" role={quitWait || !canWait ? "status" : undefined}>{intro.join(" ")}</p>
			{rows.length > 0 && (
				<ul className="rounded-xl border border-edge bg-elevated divide-y divide-edge" data-testid="quit-chats">
					{rows.slice(0, SHOWN_CHATS).map((chat) => {
						const task = find(chat.taskId);
						const project = projects.find((each) => each.id === chat.projectId)?.name;
						const mask = maskClass(chat.projectId);
						const beside = [chat.starting && t("quit.starting"), chat.subagents && t.plural("quit.subagents", chat.subagents)].filter(Boolean);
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
			{work && <CutCommands work={{ commands: listsCommands ? work.commands : [], services: quitWait ? [] : work.services }} tasks={tasks} projects={projects} />}
			{chats.length > 0 && !quitWait && !cuts && <p className="text-fg-2">{t("quit.choiceNote")}</p>}
			{subagents > 0 && !listsCommands && <p className="text-fg-2">{t("quit.subagentsNote")}</p>}
			{cuts && <p className="text-fg-2">{t("quit.cutWaitNote")}</p>}
			{unnamed && <p className="text-fg-2" role="status">{t("quit.unnamed")}</p>}
			{unsavedBoxes > 0 && <p className="text-danger" data-testid="quit-drafts">{t.plural("quit.draftsNote", unsavedBoxes)}</p>}
		</ExitDialog>
	);
}
