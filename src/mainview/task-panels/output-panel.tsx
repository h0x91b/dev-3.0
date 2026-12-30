import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { Dev3RunKind, Dev3RunView } from "../../shared/dev3-task-runs";
import { isDev3Variant } from "../../shared/dev3-agent";
import { useT, type TFunction } from "../i18n";
import { api } from "../rpc";
import { toast } from "../toast";
import { HarnessIcon } from "../harness/HarnessIcon";
import { sideOf, taskPanelSlot } from "./dock-layout";
import { columnOf, openTaskPanel, subscribeTaskDocks, taskCanDock } from "./dock-store";
import type { TaskPanelProps } from "./registry";
import { RunLog } from "./run-log";
import { hideServerLog, liveServers, OUTPUT_PANEL_ID, refreshTaskRuns, runFailed, sameRun, selectTaskRun, useSelectedRun, useTaskRuns, type RunRef } from "./task-runs";

export { OUTPUT_PANEL_ID };

/**
 * The user asked for a run's output: brings the Output tab to the front on it. False when no dock is on screen (a
 * narrow or phone layout): the tab is still opened for later, but the caller has to say where the run went.
 */
export function showTaskRunOutput(taskId: string, run: RunRef): boolean {
	selectTaskRun(taskId, run);
	openTaskPanel(taskId, OUTPUT_PANEL_ID, { activate: true, reveal: true });
	return taskCanDock(taskId);
}

export function runLabel(t: TFunction, run: RunRef): string {
	return run.kind === "dev-server" ? t("taskOutput.devServer", { name: run.name }) : t("taskOutput.script", { name: run.name });
}

/** Said beside a run that is not simply running: the green dot says that. */
function endState(t: TFunction, run: Dev3RunView): string | null {
	if (run.running) return null;
	if (run.stopped) return t("taskOutput.stopped");
	if (run.exitCode === null) return t("taskOutput.ended");
	return run.exitCode === 0 ? t("taskOutput.done") : t("taskOutput.exited", { code: String(run.exitCode) });
}

const BUTTON = "flex flex-shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs font-medium hover:bg-raised-hover disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 active:scale-[0.96]";

const PORT_POLL_MS = 3000;
const PORT_TRIES = 20;

/** The port of each running server. A status read lists every open port, so it is asked only until each has one. */
function useServerPorts(taskId: string, projectId: string | undefined, running: readonly Dev3RunView[], shown: boolean): Record<string, number> {
	const [ports, setPorts] = useState<Record<string, number>>({});
	const starts = running.map((run) => `${run.name} ${run.startedAt}`).join("\n");
	useEffect(() => {
		if (!shown || !projectId || !starts) return;
		let gone = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const look = async (left: number) => {
			const status = await api.request.getDevServerStatus({ taskId, projectId }).catch(() => null);
			if (gone) return;
			const up = status?.servers.filter((server) => server.running) ?? [];
			const found = up.flatMap((server) => [server.devPorts[0] ?? server.publishedPorts[0]].filter(Boolean).map((info) => [server.name, info.port] as const));
			setPorts(Object.fromEntries(found));
			if (left > 1 && (!status || found.length < up.length)) timer = setTimeout(look, PORT_POLL_MS, left - 1);
		};
		void look(PORT_TRIES);
		return () => {
			gone = true;
			clearTimeout(timer);
		};
	}, [taskId, projectId, starts, shown]);
	return ports;
}

function RunChip({ run, port, selected, alone, onPick }: { run: Dev3RunView; port: number | undefined; selected: boolean; alone: boolean; onPick: () => void }) {
	const t = useT();
	const state = endState(t, run);
	return (
		<div className={`flex min-w-0 items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium ${selected && !alone ? "bg-elevated text-fg" : "text-fg-2"}`}>
			<button type="button" aria-pressed={selected} onClick={onPick} className="flex min-w-0 items-center gap-1.5 rounded hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60">
				<span className={`size-2 flex-shrink-0 rounded-full ${run.running ? "bg-success" : runFailed(run) ? "bg-danger" : "bg-fg-muted/40"}`}>
					{run.running && <span className="sr-only">{`${t("taskOutput.running")} `}</span>}
				</span>
				<span className="truncate" title={runLabel(t, run)}>{run.name}</span>
				{state && <span data-testid="task-output-state" className={`flex-shrink-0 tabular-nums ${runFailed(run) ? "text-danger" : "text-fg-3"}`}>{state}</span>}
			</button>
			{run.running && port !== undefined && (
				<a href={`http://localhost:${port}`} target="_blank" rel="noopener noreferrer" aria-label={t("header.devServerOpenPort", { port: String(port) })} className="flex-shrink-0 rounded font-mono text-accent hover:text-accent-emphasis focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60">
					:{port}
				</a>
			)}
		</div>
	);
}

/**
 * A dev3 task has no terminal: its dev servers and scripts run headless, and this tab is where their output is read,
 * live. It comes to the front by itself when a server starts or fails (`task-runs.ts`). Read-only: stdin is closed.
 */
export function OutputPanel({ taskId, task, presentation }: TaskPanelProps) {
	const t = useT();
	const runs = useTaskRuns(taskId);
	const picked = useSelectedRun(taskId);
	// The column it is drawn in: a narrow pane folds it onto the other side.
	const left = useSyncExternalStore(subscribeTaskDocks, () => sideOf(columnOf(taskId, taskPanelSlot(OUTPUT_PANEL_ID)))) === "left";
	const [stopping, setStopping] = useState(false);
	const live = liveServers(runs);
	const ports = useServerPorts(taskId, task?.projectId, live.filter((run) => run.running), presentation === "docked");
	const target: RunRef | null = picked ?? live[live.length - 1] ?? runs[0] ?? null;
	const current = runs.find((run) => sameRun(run, target)) ?? null;

	// The first choice sticks: a server that starts later must not take the place of the log being read.
	useEffect(() => {
		if (!picked && target) selectTaskRun(taskId, target);
	}, [picked, target, taskId]);

	const projectId = task?.projectId;
	const stop = useCallback(async () => {
		if (!current || !projectId) return;
		setStopping(true);
		try {
			if (current.kind === "dev-server") await api.request.stopDevServer({ taskId, projectId, server: current.name });
			else await api.request.stopDev3Script({ taskId, projectId, name: current.name });
			await refreshTaskRuns(taskId, projectId);
		} catch (err) {
			toast.error(t("taskOutput.stopFailed", { error: String(err) }), { taskId });
		} finally {
			setStopping(false);
		}
	}, [current, projectId, taskId, t]);

	if (!task || !isDev3Variant(task)) return null;

	if (!target) {
		return (
			<div className="flex h-full min-h-0 items-center justify-center p-6 text-center text-sm text-fg-3" data-testid="task-output-empty">
				{t("taskOutput.empty")}
			</div>
		);
	}

	const chips = current && !live.includes(current) ? [...live, current] : live;
	const others = runs.filter((run) => !chips.includes(run));
	return (
		<div className="flex h-full min-h-0 flex-col" data-testid="task-output">
			<div className="flex flex-shrink-0 items-center gap-1 border-b border-edge px-2 py-1">
				<div role="group" aria-label={t("taskOutput.pick")} className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
					{chips.map((run) => <RunChip key={`${run.kind}\0${run.name}`} run={run} port={run.kind === "dev-server" ? ports[run.name] : undefined} selected={run === current} alone={chips.length === 1} onPick={() => selectTaskRun(taskId, run)} />)}
					{others.length > 0 && (
						<select
							aria-label={t("taskOutput.others")}
							value=""
							onChange={(event) => {
								const [kind, name] = event.target.value.split("\0") as [Dev3RunKind, string];
								selectTaskRun(taskId, { kind, name });
							}}
							className="max-w-32 truncate rounded-md border border-edge bg-base px-1.5 py-0.5 text-xs text-fg-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
						>
							<option value="" disabled>{t("taskOutput.others")}</option>
							{others.map((run) => <option key={`${run.kind}\0${run.name}`} value={`${run.kind}\0${run.name}`}>{runLabel(t, run)}</option>)}
						</select>
					)}
				</div>
				{current?.running && <button type="button" onClick={stop} disabled={stopping} className={`${BUTTON} text-danger`}>{t("taskOutput.stop")}</button>}
				{live.length > 0 && (
					<button type="button" data-testid="task-output-hide" onClick={() => hideServerLog(taskId)} className={`${BUTTON} text-fg-2 hover:text-fg`}>
						<HarnessIcon name={left ? "panel-left-close" : "panel-right-close"} className="size-3.5" />
						{t("taskOutput.hide")}
					</button>
				)}
			</div>
			<RunLog key={`${target.kind}\0${target.name}`} task={task} run={target} shown={presentation === "docked"} />
		</div>
	);
}
