import { hasDev3Terminal, hasUserTerminal, isDev3Variant } from "../../shared/dev3-agent";
import type { Task } from "../../shared/types";
import type { TFunction } from "../i18n";
import { api } from "../rpc";

type HibernateTarget = { taskId: string; projectId: string };

/** The line about the user's terminal beside dev3 Agent, which hibernating ends; null when there is none. */
export async function hibernateTerminalNote({ taskId, projectId }: HibernateTarget, t: TFunction): Promise<string | null> {
	const commands = await api.request.getUnsavedWork({ taskId, projectId, terminalOnly: true }).then((work) => work.terminalCommands, () => null);
	if (commands === undefined) return null;
	if (commands === null) return t("userTerminal.hibernateUnknown");
	return commands.length ? t("userTerminal.hibernateBusy", { commands: commands.join(", ") }) : t("userTerminal.hibernateIdle");
}

/** What hibernating this task ends and keeps, in the words of every dialog that asks. */
export async function hibernateConfirmBody(task: Task, t: TFunction): Promise<string> {
	if (isDev3Variant(task)) {
		const note = hasDev3Terminal(task) ? await hibernateTerminalNote({ taskId: task.id, projectId: task.projectId }, t) : null;
		return [t("task.hibernateConfirmBodyDev3"), ...(note ? [note] : [])].join("\n\n");
	}
	// Extra agent panes come back only through "Wake and resume agent"; a plain-shell wake starts none of them, so the dialog counts them.
	const paneCount = task.sessionState?.panes?.length ?? 0;
	const note = hasUserTerminal(task) ? await hibernateTerminalNote({ taskId: task.id, projectId: task.projectId }, t) : null;
	return [
		t("task.hibernateConfirmBody"),
		...(paneCount > 1 ? [t("task.hibernateConfirmMulti", { count: String(paneCount) })] : []),
		...(note ? [note] : []),
	].join("\n\n");
}
