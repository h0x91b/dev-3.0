import { createPortal } from "react-dom";
import { useState, type Dispatch, type ReactNode } from "react";
import type { Project, Task } from "../../shared/types";
import type { AppAction } from "../state";
import { api } from "../rpc";
import { useT } from "../i18n";
import { toast } from "../toast";
import { confirm } from "../confirm";
import { formatBytes } from "../utils/formatBytes";
import { hibernateConfirmBody } from "../utils/hibernateConfirm";
import { clearTaskTerminalEnded, focusHarnessChat } from "../harness/chat-selection";
import { requestTaskTerminalFocus } from "../terminal-focus-request";
import { notifyTmuxWindowsChanged } from "../terminal-window-nav";
import SpawnAgentModal from "../components/SpawnAgentModal";
import ScheduleMessageModal from "../components/ScheduleMessageModal";
import BugHuntersLightbox from "../components/BugHuntersLightbox";

/** One per mounted header: the items, the sheet rows and the restore control act on it. */
export interface TaskSessionController {
	openSpawnAgent: () => void;
	/** A shell of the user's own beside the chat that leads the task, on screen once it runs. */
	openTerminal: () => Promise<void>;
	openingTerminal: boolean;
	/** The + Agent dialog fixed to a dev3 chat that continues this conversation and becomes primary. */
	openMigrateToDev3: () => void;
	openBugHunters: () => void;
	openScheduleMessage: () => void;
	/** Asks first: killing the session is the one part hibernation cannot undo. */
	hibernate: () => Promise<void>;
	hibernating: boolean;
	/** The open dialog, if any; the header renders it once. */
	dialogs: ReactNode;
}

interface SessionControllerOptions {
	task: Task;
	project: Project;
	dispatch: Dispatch<AppAction>;
}

export function useTaskSessionController({ task, project, dispatch }: SessionControllerOptions): TaskSessionController {
	const t = useT();
	const [spawnModalOpen, setSpawnModalOpen] = useState(false);
	const [migrateOpen, setMigrateOpen] = useState(false);
	const [scheduleMsgOpen, setScheduleMsgOpen] = useState(false);
	const [bugHuntersOpen, setBugHuntersOpen] = useState(false);
	const [hibernating, setHibernating] = useState(false);

	const [openingTerminal, setOpeningTerminal] = useState(false);

	async function openTerminal() {
		setOpeningTerminal(true);
		try {
			const updated = await api.request.openUserTerminal({ taskId: task.id, projectId: project.id });
			dispatch({ type: "updateTask", task: updated });
			clearTaskTerminalEnded(task.id);
			focusHarnessChat(task.id, null);
			notifyTmuxWindowsChanged(task.id);
			requestTaskTerminalFocus(task.id);
		} catch (err) {
			toast.error(t("userTerminal.openFailed", { error: err instanceof Error ? err.message : String(err) }), { taskId: task.id });
		} finally {
			setOpeningTerminal(false);
		}
	}

	async function hibernate() {
		const confirmed = await confirm({
			title: t("task.hibernateConfirmTitle"),
			message: await hibernateConfirmBody(task, t),
			confirmLabel: t("task.hibernateConfirmCta"),
			danger: true,
			info: { title: task.title },
		});
		if (!confirmed) return;
		setHibernating(true);
		try {
			const { task: updated, freedRssBytes } = await api.request.hibernateTask({ taskId: task.id, projectId: project.id });
			dispatch({ type: "updateTask", task: updated });
			// "about": the reading comes from the resource monitor's last poll, which
			// can be up to one poll interval older than the kill.
			toast.success(freedRssBytes
				? t("task.hibernatedToastMem", { mem: formatBytes(freedRssBytes) })
				: t("task.hibernatedToast"), { taskId: task.id });
		} catch (err) {
			toast.error(t("task.hibernateFailed", { error: String(err) }), { taskId: task.id });
		} finally {
			setHibernating(false);
		}
	}

	const dialogs = (
		<>
			{spawnModalOpen && createPortal(
				<SpawnAgentModal task={task} project={project} onClose={() => setSpawnModalOpen(false)} />,
				document.body,
			)}
			{migrateOpen && createPortal(
				<SpawnAgentModal task={task} project={project} migrate onClose={() => setMigrateOpen(false)} />,
				document.body,
			)}
			{bugHuntersOpen && createPortal(
				<BugHuntersLightbox task={task} project={project} onClose={() => setBugHuntersOpen(false)} />,
				document.body,
			)}
			{scheduleMsgOpen && createPortal(
				<ScheduleMessageModal task={task} project={project} dispatch={dispatch} onClose={() => setScheduleMsgOpen(false)} />,
				document.body,
			)}
		</>
	);

	return {
		openSpawnAgent: () => setSpawnModalOpen(true),
		openTerminal,
		openingTerminal,
		openMigrateToDev3: () => setMigrateOpen(true),
		openBugHunters: () => setBugHuntersOpen(true),
		openScheduleMessage: () => setScheduleMsgOpen(true),
		hibernate,
		hibernating,
		dialogs,
	};
}
