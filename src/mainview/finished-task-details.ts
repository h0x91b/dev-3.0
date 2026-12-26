import { useEffect, useRef, useState } from "react";
import type { Task } from "../shared/types";
import { RPC_STATUS_EVENT, type RpcConnectionState } from "./diagnostics";
import { api } from "./rpc";
import { useT } from "./i18n";
import { toast } from "./toast";

/** Detail is the project id and the descriptions of its finished tasks; App writes them into the task store. */
export const FINISHED_DESCRIPTIONS_EVENT = "dev3:finishedDescriptions";
export interface FinishedDescriptions {
	projectId: string;
	descriptions: Record<string, string>;
}

const loading = new Map<string, Promise<unknown>>();

function once<T>(key: string, load: () => Promise<T>): Promise<T> {
	const running = loading.get(key) as Promise<T> | undefined;
	if (running) return running;
	const next = load().finally(() => loading.delete(key));
	loading.set(key, next);
	return next;
}

function loadWholeTask({ id, projectId }: Task): Promise<void> {
	return once(`task:${id}`, async () => {
		const task = await api.request.getTaskDetails({ projectId, taskId: id });
		// The push event every task store already listens to.
		if (task) window.dispatchEvent(new CustomEvent("rpc:taskUpdated", { detail: { projectId, task } }));
	});
}

function loadDescriptions(projectId: string): Promise<void> {
	return once(`descriptions:${projectId}`, async () => {
		const descriptions = await api.request.getFinishedTaskDescriptions({ projectId });
		window.dispatchEvent(new CustomEvent<FinishedDescriptions>(FINISHED_DESCRIPTIONS_EVENT, { detail: { projectId, descriptions } }));
	});
}

/** Changes on every reconnect: a dropped link fails the request in flight, and nothing else would ask for it again. */
function useReconnects(): number {
	const [count, setCount] = useState(0);
	useEffect(() => {
		const onStatus = (e: Event) => {
			if ((e as CustomEvent<{ state: RpcConnectionState }>).detail.state === "connected") setCount((n) => n + 1);
		};
		window.addEventListener(RPC_STATUS_EVENT, onStatus);
		return () => window.removeEventListener(RPC_STATUS_EVENT, onStatus);
	}, []);
	return count;
}

/**
 * Loads what a finished task came without (`Task.cardOnly`). Call it where one task is open;
 * true until the whole record is there.
 */
export function useWholeTask(task: Task | undefined): boolean {
	const t = useT();
	const reconnects = useReconnects();
	const partial = !!task?.cardOnly;
	useEffect(() => {
		if (!task?.cardOnly) return;
		loadWholeTask(task).catch((err) => toast.error(t("task.detailsLoadFailed", { error: String(err) }), { taskId: task.id }));
		// One request per opened task, not one per change of its record.
	}, [task?.id, partial, reconnects]);
	return partial;
}

/** On a fast link the descriptions arrive sooner than a notice about them could be read. */
const SHOW_LOADING_AFTER_MS = 400;

/**
 * A text search also reads descriptions, so the first one on a board of cards fetches those of its finished tasks.
 * True while that takes long enough to mention: until then the result may lack matches.
 */
export function useFinishedDescriptions(tasks: readonly Task[], needed: boolean): boolean {
	const t = useT();
	const reconnects = useReconnects();
	const [slow, setSlow] = useState(false);
	const missing = needed ? [...new Set(tasks.filter((task) => task.cardOnly === "bare").map((task) => task.projectId))].sort().join() : "";
	useEffect(() => {
		if (!missing) return;
		const timer = setTimeout(() => setSlow(true), SHOW_LOADING_AFTER_MS);
		const settle = () => { clearTimeout(timer); setSlow(false); };
		let current = true;
		Promise.all(missing.split(",").map(loadDescriptions))
			.catch((err) => toast.error(t("task.descriptionsLoadFailed", { error: String(err) })))
			.finally(() => { if (current) settle(); });
		return () => { current = false; settle(); };
	}, [missing, reconnects]);
	return slow;
}

/** Finished tasks asked for at once: packing a whole large board would hold the app's main thread too long. */
const WHOLE_TASKS_AT_ONCE = 400;

async function loadWholeTasks(projectId: string, ids: readonly string[]): Promise<Map<string, Task>> {
	const whole = new Map<string, Task>();
	for (let from = 0; from < ids.length; from += WHOLE_TASKS_AT_ONCE) {
		const taskIds = ids.slice(from, from + WHOLE_TASKS_AT_ONCE);
		for (const task of await api.request.getTasks({ projectId, finishedTasks: "whole", taskIds })) whole.set(task.id, task);
	}
	return whole;
}

/** An extension reads any field of any task on the board (`ctx.board`), so while one may, the board is held without cards.
 * True while it still holds some; false once loading them failed, which is said in a toast. */
export function useWholeBoard(tasks: readonly Task[], needed: boolean, setTasks: (projectId: string, tasks: Task[]) => void): boolean {
	const t = useT();
	const reconnects = useReconnects();
	const [failed, setFailed] = useState("");
	const latest = useRef(tasks);
	latest.current = tasks;
	const missing = needed ? [...new Set(tasks.filter((task) => task.cardOnly).map((task) => task.projectId))].sort().join() : "";
	useEffect(() => {
		if (!missing) return;
		let cancelled = false;
		Promise.all(missing.split(",").map(async (projectId) => {
			const ofProject = () => latest.current.filter((task) => task.projectId === projectId);
			const whole = await once(`board:${projectId}`, () => loadWholeTasks(projectId, ofProject().filter((task) => task.cardOnly).map((task) => task.id)));
			// What changed or came meanwhile was pushed whole and stays as it is.
			if (!cancelled) setTasks(projectId, ofProject().map((task) => (task.cardOnly ? whole.get(task.id) ?? task : task)));
		})).then(() => setFailed(""), (err) => {
			if (cancelled) return;
			setFailed(missing);
			toast.error(t("task.descriptionsLoadFailed", { error: String(err) }));
		});
		return () => { cancelled = true; };
	}, [missing, reconnects]);
	return !!missing && missing !== failed;
}
