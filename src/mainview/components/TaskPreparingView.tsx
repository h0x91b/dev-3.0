import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { MAX_START_TRIES } from "../../shared/pending-start";
import { isDev3Variant } from "../../shared/dev3-agent";
import type { PreparingStage, Project, Task } from "../../shared/types";
import { getPreparingStageProgress } from "../../shared/types";
import { api } from "../rpc";
import { toast } from "../toast";
import { useT } from "../i18n";
import { startErrorMessage } from "../utils/preparationFailureMessage";
import { formatClock } from "../harness/turn-figures";
import { useSharedClockValue } from "../hooks/useNow";

/** How often the running setup script's output is read again. */
export const SETUP_OUTPUT_POLL_MS = 2000;

export const PREPARING_STAGE_LABELS = {
	"resolving-config": "task.preparingStage.resolvingConfig",
	"fetching-origin": "task.preparingStage.fetchingOrigin",
	"creating-worktree": "task.preparingStage.creatingWorktree",
	"cloning-shared-paths": "task.preparingStage.cloningSharedPaths",
	"running-setup": "task.preparingStage.runningSetup",
	"launching-pty": "task.preparingStage.launchingPty",
} as const satisfies Record<PreparingStage, string>;

/** What a preparing task says: a start that a restart cut off says that it goes on. */
export function preparingLabels(task: Task, t: ReturnType<typeof useT>): { title: string; stage: string } {
	// Another dev3 version on this board may store a step this one does not have.
	const stage = t(PREPARING_STAGE_LABELS[task.preparingStage ?? "resolving-config"] ?? PREPARING_STAGE_LABELS["creating-worktree"]);
	const tries = task.pendingStart?.tries ?? 1;
	if (tries < 2) return { title: t("task.preparing"), stage };
	return { title: t("task.startingAgain"), stage: t("task.startingAgainStage", { stage, n: String(tries), total: String(MAX_START_TRIES) }) };
}

/** How long the current step has run, so a slow one is seen to be going on. */
export function PreparingStepTime({ since }: { since: string }) {
	const startedAt = Date.parse(since);
	const elapsed = useSharedClockValue(1_000, (now) => (Number.isFinite(startedAt) ? formatClock(now - startedAt) : ""));
	return <span className="shrink-0 text-xs font-normal tabular-nums text-fg-3">{elapsed}</span>;
}

interface TaskPreparingViewProps {
	task: Task;
	project: Project;
	/** Called with the reverted (todo) task after the user cancels preparation. */
	onCancelled?: (task: Task) => void;
}

/**
 * Full-pane loading state shown in the main task view while a task's worktree
 * is still being created (git clone, sparse checkout, etc.). Mirrors the
 * compact preparing overlay on the Kanban card so clicking a still-preparing
 * task surfaces progress instead of a stale/empty terminal.
 */
function TaskPreparingView({ task, project, onCancelled }: TaskPreparingViewProps) {
	const t = useT();
	const [cancelling, setCancelling] = useState(false);

	const stage = task.preparingStage ?? "resolving-config";
	const progress = Math.max(
		4,
		Math.min(
			100,
			typeof task.preparingProgress === "number" ? task.preparingProgress : getPreparingStageProgress(stage),
		),
	);
	const { title, stage: stageLabel } = preparingLabels(task, t);
	// A terminal task streams its setup in its pane; a dev3 task runs it headless, so its output is shown here.
	const showsSetupOutput = stage === "running-setup" && isDev3Variant(task);

	async function handleCancel() {
		if (cancelling) return;
		setCancelling(true);
		try {
			const updated = await api.request.cancelTaskPreparation({ taskId: task.id, projectId: project.id });
			onCancelled?.(updated);
		} catch (err) {
			toast.error(t("task.failedMove", { error: startErrorMessage(err, t) }), { taskId: task.id });
			setCancelling(false);
		}
	}

	return (
		<div className="flex items-center justify-center h-full">
			<div className="bg-raised border border-edge rounded-lg p-6 max-w-md w-full space-y-4">
				<div className="flex items-center gap-2 font-medium text-fg">
					<div className="w-4 h-4 border-2 border-fg-muted/30 border-t-accent rounded-full animate-spin" />
					<span>{title}</span>
				</div>
				<div className="flex items-baseline justify-between gap-3 text-fg-2 text-sm">
					<span>{stageLabel}</span>
					{task.preparingStartedAt && <PreparingStepTime since={task.preparingStartedAt} />}
				</div>
				<div
					className="h-1.5 w-full overflow-hidden rounded-full bg-fg/10"
					role="progressbar"
					aria-label={title}
					aria-valuemin={0}
					aria-valuemax={100}
					aria-valuenow={progress}
					aria-valuetext={stageLabel}
				>
					<div
						className="h-full rounded-full bg-accent transition-[width] duration-300 ease-out"
						style={{ width: `${progress}%` }}
					/>
				</div>
				{showsSetupOutput && <SetupScriptOutput taskId={task.id} projectId={project.id} />}
				<div className="flex justify-end pt-2">
					<button
						onClick={handleCancel}
						disabled={cancelling}
						className="px-4 py-2 bg-danger/10 text-danger rounded text-sm font-medium hover:bg-danger/20 transition-colors disabled:cursor-not-allowed disabled:opacity-60"
					>
						{t("task.cancel")}
					</button>
				</div>
			</div>
		</div>
	);
}

/** The headless setup script's last lines (redacted host-side), read again while it runs. */
function SetupScriptOutput({ taskId, projectId }: { taskId: string; projectId: string }) {
	const t = useT();
	const [tail, setTail] = useState("");
	const outputRef = useRef<HTMLPreElement>(null);
	// Follows the newest line, like a terminal, until the user scrolls up to read.
	const following = useRef(true);
	useLayoutEffect(() => {
		const el = outputRef.current;
		if (el && following.current) el.scrollTop = el.scrollHeight;
	}, [tail]);
	useEffect(() => {
		let cancelled = false;
		const read = () => {
			api.request.getSetupScriptOutput({ taskId, projectId }).then(
				(output) => {
					if (!cancelled) setTail(output.tail);
				},
				() => {},
			);
		};
		read();
		const timer = setInterval(read, SETUP_OUTPUT_POLL_MS);
		return () => {
			cancelled = true;
			clearInterval(timer);
		};
	}, [taskId, projectId]);
	return (
		<pre
			ref={outputRef}
			onScroll={(event) => {
				const el = event.currentTarget;
				following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 8;
			}}
			data-testid="setup-script-output"
			aria-label={t("task.setupOutputLabel")}
			className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded bg-base px-3 py-2 font-mono text-xs text-fg-2"
		>
			{tail || t("task.setupOutputEmpty")}
		</pre>
	);
}

export default TaskPreparingView;
