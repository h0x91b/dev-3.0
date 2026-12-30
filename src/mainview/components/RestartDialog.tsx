import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import type { Project, Task } from "../../shared/types";
import { useT } from "../i18n";
import { CutCommands, ExitDialog, primaryButton, quietButton, secondaryButton, useRestartCommands } from "./CutCommands";

interface RestartDialogProps {
	tasks: Task[];
	projects: Project[];
	/** Restart by itself once the commands are done. */
	onWhenDone: () => void;
	/** Restart now and cut off these commands, the ones on screen. */
	onNow: (commandIds: string[]) => void;
	onClose: () => void;
}

/** Asks before a restart for an update cuts off background commands of the agents. */
export default function RestartDialog({ tasks, projects, onWhenDone, onNow, onClose }: RestartDialogProps) {
	const t = useT();
	const mainRef = useRef<HTMLButtonElement>(null);
	const { value: work } = useRestartCommands(true);
	const count = work?.commands.length ?? 0;
	useEffect(() => mainRef.current?.focus(), [work === null]);
	if (!work) return null;
	return createPortal(
		<ExitDialog
			testId="restart-dialog"
			title={count > 0 ? t.plural("restart.cutTitle", count) : t("restart.nothingLeftTitle")}
			onClose={onClose}
			buttons={(
				<>
					<button type="button" onClick={onClose} className={quietButton}>{t("quit.cancel")}</button>
					{count > 0 && <button type="button" onClick={() => onNow(work.commands.map(({ id }) => id))} data-testid="restart-now" className={secondaryButton}>{t("update.restartNow")}</button>}
					<button ref={mainRef} type="button" onClick={onWhenDone} data-testid="restart-when-done" className={primaryButton}>{t(count > 0 ? "restart.whenDone" : "update.restartBtn")}</button>
				</>
			)}
		>
			<p className="text-fg-2" role="status">{t(count > 0 ? "restart.cutBody" : "restart.nothingLeft")}</p>
			<CutCommands work={work} tasks={tasks} projects={projects} />
			{count > 0 && <p className="text-fg-2">{t("restart.waitNote")}</p>}
		</ExitDialog>,
		document.body,
	);
}
