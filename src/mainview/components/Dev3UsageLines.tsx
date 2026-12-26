import { useT } from "../i18n";

/** A task's line; opens the task where it can. */
export function UsageTaskRow({ title, value, onClick }: { title: string; value: string; onClick?: () => void }) {
	return (
		<li>
			<button
				type="button"
				onClick={onClick}
				disabled={!onClick}
				className="-mx-1.5 flex w-[calc(100%+0.75rem)] items-center justify-between gap-2 rounded-md px-1.5 py-1 text-left hover:bg-overlay-hover disabled:cursor-default disabled:hover:bg-transparent transition-colors"
			>
				<span className="min-w-0 truncate text-fg-2 streamer-private">{title}</span>
				<span className="shrink-0 tabular-nums text-fg-2">{value}</span>
			</button>
		</li>
	);
}

function Line({ label, value, title, testId }: { label: string; value: string; title?: string; testId: string }) {
	return (
		<div className="flex items-baseline justify-between gap-2" title={title} data-testid={testId}>
			<span className="min-w-0 text-fg">{label}</span>
			<span className="shrink-0 tabular-nums text-fg-2">{value}</span>
		</div>
	);
}

interface Dev3Usage {
	app: number;
	/** The engine runs, and its share is inside `app`. */
	appIncludesEngine?: boolean;
	engine: number | null;
	taskCount: number;
	tasksTotal: number;
	/** The heaviest ones. */
	tasks: Array<{ shortId: string; taskId: string | null; title: string; projectId: string; value: number }>;
	unknown: number;
	unknownNames: string[];
}

/**
 * dev3's part of a CPU or memory breakdown: the app, the dev3 Agent engine, the tasks and what no task is known for,
 * each on its own line, so the work of a task never reads as the app's.
 */
export default function Dev3UsageLines({
	usage,
	tasksLabel,
	format,
	openTask,
}: {
	usage: Dev3Usage;
	tasksLabel: string;
	/** `approximate`: a figure that is an estimate, not a reading. */
	format: (value: number, approximate?: boolean) => string;
	openTask: (taskId: string | null, projectId: string) => (() => void) | undefined;
}) {
	const t = useT();
	const more = usage.taskCount - usage.tasks.length;
	const moreValue = usage.tasksTotal - usage.tasks.reduce((sum, task) => sum + task.value, 0);
	return (
		<>
			<Line label={t(usage.appIncludesEngine ? "usage.appWithEngine" : "usage.app")} value={format(usage.app)} testId="usage-app" />
			{usage.engine !== null && <Line label={t("usage.engine")} value={format(usage.engine, true)} title={t("usage.engineHint")} testId="usage-engine" />}
			<Line label={tasksLabel} value={format(usage.tasksTotal, true)} testId="usage-tasks" />
			{usage.tasks.length > 0 && (
				<ul className="flex flex-col border-l border-edge pl-3">
					{usage.tasks.map((task) => (
						<UsageTaskRow key={task.shortId} title={task.title || task.shortId} value={format(task.value)} onClick={openTask(task.taskId, task.projectId)} />
					))}
					{more > 0 && (
						<li className="flex items-baseline justify-between gap-2 py-1 text-fg-3">
							<span>{t.plural("usage.moreTasks", more)}</span>
							<span className="shrink-0 tabular-nums">{format(Math.max(0, moreValue))}</span>
						</li>
					)}
				</ul>
			)}
			{usage.unknownNames.length > 0 && (
				<div className="flex flex-col gap-0.5">
					<Line label={t("usage.unknown")} value={format(usage.unknown)} testId="usage-unknown" />
					<span className="truncate text-dense text-fg-muted streamer-private">{usage.unknownNames.join(", ")}</span>
				</div>
			)}
		</>
	);
}
