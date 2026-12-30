import { type ReactNode, useEffect, useRef, useState } from "react";
import type { Project, Task } from "../../shared/types";
import { useEscapeKey } from "../hooks/useEscapeKey";
import { useRestartWait } from "../hooks/useRestartWait";
import { useT } from "../i18n";
import { api, isElectrobun } from "../rpc";
import type { Route } from "../state";
import { toast } from "../toast";
import { CutCommands, useRestartCommands } from "./CutCommands";
import RestartBlockerList from "./RestartBlockerList";

/** What a quit that waits is waiting for, in a sentence and in a chip; null while none waits. */
export function useQuitWait(): { chip: string; text: string } | null {
	const t = useT();
	const { source, phase, working, commands, turnsWait, other, starting, typing, drafts } = useRestartWait();
	if (source !== "quit" || phase === "idle") return null;
	if (phase === "restarting") return { chip: t("quit.chipNow"), text: t("quit.waitingOther") };
	if (commands > 0) return { chip: t.plural("quit.chipCommands", commands), text: t.plural(turnsWait ? "quit.waitingCommandsPaused" : "quit.waitingCommands", commands) };
	if (drafts > 0) return { chip: t("quit.chipDrafts"), text: t("quit.waitingDrafts") };
	if (typing) return { chip: t("quit.chipPause"), text: t("quit.waitingTyping") };
	if (working === 0 && starting > 0) return { chip: t("quit.chipOther"), text: t.plural("quit.waitingStarts", starting) };
	if (working === 0 && other > 0) return { chip: t("quit.chipOther"), text: t("quit.waitingOther") };
	return { chip: t.plural("quit.chip", working), text: t.plural("quit.waitingBody", working) };
}

interface QuitWaitChipProps {
	/** On a phone the chip is the spinner with the number of chats. */
	isNarrow: boolean;
	spinner: ReactNode;
	tasks: Task[];
	projects: Project[];
	currentProjectId: string | null;
	navigate: (route: Route) => void;
}

/** The quit that waits, in the update chip's place: what holds it, a way to quit now, a way to call it off. */
export default function QuitWaitChip({ isNarrow, spinner, tasks, projects, currentProjectId, navigate }: QuitWaitChipProps) {
	const t = useT();
	const wait = useRestartWait();
	const quitWait = useQuitWait();
	const [open, setOpen] = useState(false);
	const { value: work } = useRestartCommands(open && wait.commands > 0);
	const ref = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (!open) return;
		// The list of chats opens in a panel at the end of the page.
		const close = (e: MouseEvent) => {
			const target = e.target as Element;
			if (!ref.current?.contains(target) && !target.closest("[data-header-flyout], [data-bottom-sheet]")) setOpen(false);
		};
		document.addEventListener("mousedown", close, true);
		return () => document.removeEventListener("mousedown", close, true);
	}, [open]);
	useEscapeKey(() => setOpen(false), { enabled: open });
	if (!quitWait) return null;
	const ending = wait.phase === "restarting";

	/** The commands in the panel are the ones agreed to; another that began since is shown first. */
	async function quitNow() {
		const outcome = await api.request.quitApp({ wait: false, ...(work ? { cutCommands: work.commands.map(({ id }) => id) } : {}) });
		if (outcome?.unnamed) toast.info(t("quit.unnamed"), { source: "menu" });
	}

	async function cancel() {
		setOpen(false);
		const { cancelled } = await api.request.cancelPendingRestart();
		if (cancelled) toast.info(t("quit.cancelled"), { source: "menu" });
	}

	return (
		<div className="relative" ref={ref}>
			<button
				type="button"
				data-testid="quit-chip"
				disabled={ending}
				aria-busy
				aria-expanded={open}
				aria-label={quitWait.text}
				onClick={() => setOpen((shown) => !shown)}
				className="header-anim flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-accent/15 text-accent transition-colors enabled:hover:bg-accent/25"
			>
				{spinner}
				<span className="text-micro font-semibold tabular-nums whitespace-nowrap">{isNarrow ? wait.commands || wait.working || null : quitWait.chip}</span>
			</button>
			{open && !ending && (
				<div className="absolute right-0 top-full mt-1.5 z-50">
					<div data-flyout-host className="w-80 max-w-[calc(100vw-1rem)] max-h-[calc(100dvh-5rem)] overflow-y-auto glass-float border border-edge rounded-xl shadow-2xl p-4 space-y-3">
						<div className="text-fg text-sm font-semibold">{t("quit.waitingTitle")}</div>
						<p className="text-fg-2 text-xs" role="status">{quitWait.text}</p>
						{work && <CutCommands work={work} tasks={tasks} projects={projects} dense />}
						<RestartBlockerList chats={wait.commands > 0 ? [] : wait.chats} waiting draftsHeld={wait.drafts} tasks={tasks} projects={projects} currentProjectId={currentProjectId} navigate={navigate} onOpen={() => setOpen(false)} />
						<div className="flex flex-wrap gap-2">
							{/* A browser tab never ends the app on another machine. */}
							{isElectrobun && (
								<button type="button" onClick={() => void quitNow()} data-testid="quit-now" className="flex-1 whitespace-nowrap px-3 py-2 text-sm font-medium secondary-lift rounded-lg text-fg border transition-colors">{t("quit.now")}</button>
							)}
							<button type="button" onClick={() => void cancel()} data-testid="quit-cancel" className="flex-1 whitespace-nowrap px-3 py-2 text-sm font-medium secondary-lift rounded-lg text-fg border transition-colors">{t("quit.cancelWait")}</button>
						</div>
					</div>
				</div>
			)}
		</div>
	);
}
