/**
 * Whose direct children dev3's process has right now. `spawn.ts` and the dev3 Agent host note each one, because a
 * child of dev3's own pid looks the same from outside whether it is dev3's `git status` or a task's test run.
 */

/** An environment may also hold a note to unset the variable. */
const TASK_ID = /^[0-9a-f]{8}/;
/** A process table is read after it was taken, `ps` itself is in it: a note outlives its process by this much. */
const KEEP_MS = 30_000;

/** `taskId`: null for dev3's own helper. */
const started = new Map<number, { taskId: string | null; endedAt?: number }>();

export function noteStartedProcess(pid: number | undefined, taskId: string | null | undefined): void {
	if (pid) started.set(pid, { taskId: taskId && TASK_ID.test(taskId) ? taskId : null });
	dropEnded();
}

export function forgetStartedProcess(pid: number | undefined): void {
	const note = pid ? started.get(pid) : undefined;
	if (note) note.endedAt = Date.now();
}

function dropEnded(): void {
	for (const [pid, { endedAt }] of started) if (endedAt && Date.now() - endedAt > KEEP_MS) started.delete(pid);
}

/** pid → the task it works for, or null for dev3's own helper. */
export function startedProcesses(): ReadonlyMap<number, string | null> {
	return new Map([...started].map(([pid, { taskId }]) => [pid, taskId]));
}

/** The processes dev3 Agent's engine runs in, beside dev3's own: what one starts is a task's, as with dev3's own children. */
const engine = new Set<number>();

export const noteEngineProcess = (pid: number): void => void engine.add(pid);
export const forgetEngineProcess = (pid: number): void => void engine.delete(pid);
export const engineProcesses = (): ReadonlySet<number> => new Set(engine);
