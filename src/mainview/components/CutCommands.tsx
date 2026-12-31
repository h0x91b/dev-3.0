import { type ReactNode, type Ref, useCallback, useEffect, useState } from "react";
import type { RestartCommand, RestartCommands } from "../../shared/restart-wait";
import { getTaskTitle, taskSeqLabel, type Project, type Task } from "../../shared/types";
import { useEscapeKey } from "../hooks/useEscapeKey";
import { useLocale, useT } from "../i18n";
import { api } from "../rpc";
import { useProjectPrivacy } from "../sensitive-projects";
import { useFocusTrap } from "../utils/useFocusTrap";
import { useBlockerTasks } from "./RestartBlockerList";

const POLL_MS = 2_000;
const SHOWN_COMMANDS = 6;
const SHOWN_SERVICES = 3;

/** Read again and again while `read` is wanted; null until the first answer, and `refresh` asks at once. */
export function usePolled<T>(active: boolean, read: () => Promise<T>): { value: T | null; refresh: () => Promise<void> } {
	const [value, setValue] = useState<T | null>(null);
	const refresh = useCallback(async () => {
		try {
			setValue((await read()) ?? null);
		} catch (err) {
			// The buttons work without the list.
			console.warn("[restart] could not read what runs", err);
		}
	}, []);
	useEffect(() => {
		if (!active) {
			setValue(null);
			return;
		}
		void refresh();
		const id = setInterval(refresh, POLL_MS);
		return () => clearInterval(id);
	}, [active, refresh]);
	return { value, refresh };
}

export const useRestartCommands = (active: boolean) => usePolled<RestartCommands>(active, async () => api.request.getRestartCommands());

/** Whole minutes in the locale's short units, "41 min", and hours from one hour on. */
function spanOf(ms: number, locale: string): string {
	const unit = (value: number, name: "minute" | "hour") => new Intl.NumberFormat(locale, { style: "unit", unit: name, unitDisplay: "short" }).format(value);
	const total = Math.max(1, Math.round(ms / 60_000));
	const [hours, rest] = [Math.floor(total / 60), total % 60];
	return hours === 0 ? unit(rest, "minute") : rest === 0 ? unit(hours, "hour") : `${unit(hours, "hour")} ${unit(rest, "minute")}`;
}

interface CutCommandsProps {
	work: RestartCommands;
	tasks: Task[];
	projects: Project[];
	/** In the header's panels, where the services line and the notes under a command have no room. */
	dense?: boolean;
}

/** The background commands a restart or a quit cuts off, with their tasks and times, and the services it only stops. */
export function CutCommands({ work, tasks, projects, dense = false }: CutCommandsProps) {
	const t = useT();
	const [locale] = useLocale();
	const { maskClass } = useProjectPrivacy();
	const { commands, services } = work;
	const find = useBlockerTasks([...commands, ...services], tasks);
	const note = ({ leftMs, maybeServer }: RestartCommand) =>
		maybeServer ? t("restart.maybeServer", { time: spanOf(maybeServer.silentMs, locale) }) : leftMs !== undefined ? t("restart.endsWithin", { time: spanOf(leftMs, locale) }) : null;
	const text = dense ? "text-xs" : "text-sm";
	return (
		<>
			{commands.length > 0 && (
				<ul aria-label={t("restart.commandsLabel")} data-testid="cut-commands" className={`rounded-xl border border-edge divide-y divide-edge ${dense ? "" : "bg-elevated"}`}>
					{commands.slice(0, SHOWN_COMMANDS).map((command) => {
						const task = find(command.taskId);
						const mask = maskClass(command.projectId);
						const project = projects.length > 1 ? projects.find((each) => each.id === command.projectId)?.name : undefined;
						const extra = dense ? null : note(command);
						return (
							<li key={command.id} data-testid="cut-command" className={`min-w-0 ${dense ? "px-2.5 py-1.5" : "px-3 py-2"}`}>
								<div className={`flex min-w-0 items-baseline gap-3 ${text}`}>
									<span title={mask ? undefined : command.name} className={`min-w-0 flex-1 truncate text-fg ${mask}`}>{command.name}</span>
									<span className="shrink-0 tabular-nums text-fg-2">{spanOf(command.elapsedMs, locale)}</span>
								</div>
								<div className={`flex min-w-0 items-baseline gap-1.5 text-fg-3 ${dense ? "text-micro" : "text-xs"}`}>
									{task && <span className="shrink-0 font-mono text-micro font-semibold text-accent">#{taskSeqLabel(task)}</span>}
									<span className={`min-w-0 truncate ${mask}`}>{task ? getTaskTitle(task) : task === null ? t("update.blockerGone") : "…"}</span>
									{project && !dense && <span className={`min-w-0 max-w-[40%] shrink-0 truncate ${mask}`}>· {project}</span>}
								</div>
								{extra && <div className="text-xs text-fg-3">{extra}</div>}
							</li>
						);
					})}
					{commands.length > SHOWN_COMMANDS && <li className="px-3 py-2 text-xs text-fg-3">{t.plural("quit.more", commands.length - SHOWN_COMMANDS)}</li>}
				</ul>
			)}
			{!dense && services.length > 0 && (
				<p className="text-xs text-fg-3" data-testid="cut-services">
					{t.plural("restart.services", services.length)}{" "}
					{services.slice(0, SHOWN_SERVICES).map((service, i) => {
						const task = find(service.taskId);
						return (
							<span key={service.id}>
								{i > 0 && ", "}
								<span className={maskClass(service.projectId)}>{service.name}</span>
								{task && ` (#${taskSeqLabel(task)})`}
							</span>
						);
					})}
					{services.length > SHOWN_SERVICES && ` ${t.plural("quit.more", services.length - SHOWN_SERVICES)}`}. {t("restart.servicesNote")}
				</p>
			)}
		</>
	);
}

const button = "whitespace-nowrap px-4 py-2 text-sm rounded-lg transition-colors disabled:opacity-50 max-sm:w-full max-sm:min-h-11";
export const quietButton = `${button} text-fg-2 hover:text-fg hover:bg-overlay-hover`;
export const secondaryButton = `${button} font-medium secondary-lift text-fg border`;
export const primaryButton = `${button} font-medium bg-accent-fill text-white hover:bg-accent-fill-hover`;

interface ExitDialogProps {
	testId: string;
	title: string;
	onClose: () => void;
	children: ReactNode;
	/** Least important first; on a phone they stack with the main one on top. */
	buttons: ReactNode;
}

/** The dialog before a restart and before a quit. It lies over the "Move to Applications" gate, whose Quit opens it. */
export function ExitDialog({ testId, title, onClose, children, buttons }: ExitDialogProps) {
	const trapRef: Ref<HTMLDivElement> = useFocusTrap<HTMLDivElement>();
	useEscapeKey(onClose);
	return (
		<div
			className="fixed inset-0 z-[210] flex items-center justify-center bg-black/50 glass-scrim"
			onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
		>
			<div
				ref={trapRef}
				role="dialog"
				aria-modal="true"
				data-confirm-panel
				aria-labelledby={`${testId}-title`}
				aria-describedby={`${testId}-body`}
				data-testid={testId}
				tabIndex={-1}
				className="glass-dialog border border-edge rounded-2xl shadow-2xl w-[32rem] max-w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto p-6 max-sm:p-4 space-y-4 outline-none"
			>
				<h2 id={`${testId}-title`} className="text-fg text-lg font-semibold text-balance">{title}</h2>
				<div id={`${testId}-body`} className="space-y-3 text-sm leading-relaxed">{children}</div>
				<div className="flex items-center justify-end gap-2 pt-1 max-sm:flex-col-reverse sm:flex-wrap">{buttons}</div>
			</div>
		</div>
	);
}
