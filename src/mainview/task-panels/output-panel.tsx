import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Dev3RunKind, Dev3RunView } from "../../shared/dev3-task-runs";
import { isDev3Variant } from "../../shared/dev3-agent";
import { useT, type TFunction } from "../i18n";
import { api } from "../rpc";
import { toast } from "../toast";
import { openTaskPanel, taskCanDock } from "./dock-store";
import type { TaskPanelProps } from "./registry";

export const OUTPUT_PANEL_ID = "builtin:output";

const LIST_POLL_MS = 1500;
const LOG_POLL_MS = 1000;
const LOG_LINES = 400;

interface RunRef {
	kind: Dev3RunKind;
	name: string;
}

/** The run each task's Output tab shows, set by whatever just started one. */
const picked = new Map<string, RunRef>();
const listeners = new Set<() => void>();
let version = 0;

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

/**
 * Brings a dev3 task's Output tab to the front, on the run that was just started. False when no dock is on screen
 * (a narrow or phone layout): the tab is still opened for later, but the caller has to say where the run went.
 */
export function showTaskRunOutput(taskId: string, run: RunRef): boolean {
	picked.set(taskId, run);
	version++;
	for (const listener of listeners) listener();
	openTaskPanel(taskId, OUTPUT_PANEL_ID, { activate: true, reveal: true });
	return taskCanDock(taskId);
}

export function resetTaskOutputForTests(): void {
	picked.clear();
	version = 0;
}

const sameRun = (a: RunRef | null | undefined, b: RunRef | null | undefined) => !!a && !!b && a.kind === b.kind && a.name === b.name;

export function runLabel(t: TFunction, run: RunRef): string {
	return run.kind === "dev-server" ? t("taskOutput.devServer", { name: run.name }) : t("taskOutput.script", { name: run.name });
}

function runState(t: TFunction, run: Dev3RunView): string {
	if (run.running) return t("taskOutput.running");
	if (run.stopped) return t("taskOutput.stopped");
	if (run.exitCode === null) return t("taskOutput.ended");
	return run.exitCode === 0 ? t("taskOutput.done") : t("taskOutput.exited", { code: String(run.exitCode) });
}

/**
 * A dev3 task has no terminal: its dev servers and scripts run headless, and this tab is where their output is read.
 * Read-only on purpose (stdin is closed); Stop is the one action. Polls only while it is the tab on screen.
 */
export function OutputPanel({ taskId, task, presentation }: TaskPanelProps) {
	const t = useT();
	const projectId = task?.projectId;
	const shown = presentation === "docked" && !!projectId && isDev3Variant(task);
	useSyncExternalStore(subscribe, () => version);
	const [runs, setRuns] = useState<Dev3RunView[]>([]);
	const [selected, setSelected] = useState<RunRef | null>(null);
	const [log, setLog] = useState<string | null>(null);
	const [stopping, setStopping] = useState(false);
	const logRef = useRef<HTMLPreElement>(null);
	const stickRef = useRef(true);

	const request = picked.get(taskId);
	useEffect(() => {
		if (!request) return;
		setSelected(request);
		picked.delete(taskId);
	}, [request, taskId]);

	useEffect(() => {
		if (!shown || !projectId) return;
		let cancelled = false;
		const load = () => {
			api.request.listDev3Runs({ taskId, projectId }).then((next) => !cancelled && setRuns(next), () => {});
		};
		load();
		const timer = setInterval(load, LIST_POLL_MS);
		return () => {
			cancelled = true;
			clearInterval(timer);
		};
	}, [shown, taskId, projectId, selected?.kind, selected?.name]);

	const current = runs.find((run) => sameRun(run, selected)) ?? (selected ? null : runs[0] ?? null);
	const target: RunRef | null = current ?? selected;

	useEffect(() => {
		setLog(null);
		stickRef.current = true;
	}, [target?.kind, target?.name]);

	useEffect(() => {
		if (!shown || !projectId || !target) return;
		let cancelled = false;
		const load = () => {
			api.request.readDev3RunLog({ taskId, projectId, kind: target.kind, name: target.name, lines: LOG_LINES })
				.then((tail) => !cancelled && setLog(tail.text), () => {});
		};
		load();
		const timer = setInterval(load, LOG_POLL_MS);
		return () => {
			cancelled = true;
			clearInterval(timer);
		};
	}, [shown, taskId, projectId, target?.kind, target?.name]);

	useEffect(() => {
		const el = logRef.current;
		if (el && stickRef.current) el.scrollTop = el.scrollHeight;
	}, [log]);

	const stop = useCallback(async () => {
		if (!current || !projectId) return;
		setStopping(true);
		try {
			if (current.kind === "dev-server") await api.request.stopDevServer({ taskId, projectId, server: current.name });
			else await api.request.stopDev3Script({ taskId, projectId, name: current.name });
			setRuns(await api.request.listDev3Runs({ taskId, projectId }));
		} catch (err) {
			toast.error(t("taskOutput.stopFailed", { error: String(err) }), { taskId });
		} finally {
			setStopping(false);
		}
	}, [current, projectId, taskId, t]);

	if (!task || !isDev3Variant(task)) return null;

	if (runs.length === 0 && !target) {
		return (
			<div className="flex h-full min-h-0 items-center justify-center p-6 text-center text-sm text-fg-3" data-testid="task-output-empty">
				{t("taskOutput.empty")}
			</div>
		);
	}

	const options = current || !target ? runs : [...runs, { ...target, running: false, exitCode: null, stopped: false, startedAt: "", logPath: "" }];
	return (
		<div className="flex h-full min-h-0 flex-col" data-testid="task-output">
			<div className="flex flex-shrink-0 items-center gap-2 border-b border-edge px-3 py-2">
				<select
					aria-label={t("taskOutput.pick")}
					value={target ? `${target.kind}\0${target.name}` : ""}
					onChange={(event) => {
						const [kind, name] = event.target.value.split("\0") as [Dev3RunKind, string];
						setSelected({ kind, name });
					}}
					className="min-w-0 flex-1 truncate rounded-md border border-edge bg-base px-2 py-1 text-sm text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
				>
					{options.map((run) => (
						<option key={`${run.kind}\0${run.name}`} value={`${run.kind}\0${run.name}`}>{runLabel(t, run)}</option>
					))}
				</select>
				{current && (
					<span
						data-testid="task-output-state"
						className={`flex-shrink-0 text-xs tabular-nums ${current.running ? "text-success" : current.exitCode ? "text-danger" : "text-fg-3"}`}
					>
						{runState(t, current)}
					</span>
				)}
				{current?.running && (
					<button
						type="button"
						onClick={stop}
						disabled={stopping}
						className="flex-shrink-0 rounded-md px-2 py-1 text-xs font-medium text-danger hover:bg-danger/10 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 active:scale-[0.96]"
					>
						{t("taskOutput.stop")}
					</button>
				)}
			</div>
			<pre
				ref={logRef}
				onScroll={(event) => {
					const el = event.currentTarget;
					stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 32;
				}}
				data-testid="task-output-log"
				className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words px-3 py-2 font-mono text-dense leading-relaxed text-fg-2"
			>
				{log === null ? "" : log || t("taskOutput.noOutput")}
			</pre>
		</div>
	);
}
