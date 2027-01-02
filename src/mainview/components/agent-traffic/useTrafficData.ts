import { useCallback, useEffect, useMemo, useState } from "react";
import type { Project, Task } from "../../../shared/types";
import { getTrafficState, loadTraffic, subscribeTraffic } from "../../agent-traffic";
import { DEFAULT_LOG_RETENTION_DAYS } from "../../../shared/log-retention";
import { api } from "../../rpc";
import { useProjectPrivacy } from "../../sensitive-projects";
import { endpointKey } from "./traffic-model";

export function useTrafficData(cutoff?: number) {
	const requestedCutoff = Number.isFinite(cutoff) ? cutoff : undefined;
	const { isLocked } = useProjectPrivacy();
	const [projects, setProjects] = useState<Project[]>([]);
	const [tasks, setTasks] = useState<Task[]>([]);
	const [loading, setLoading] = useState(true);
	const [historyLoading, setHistoryLoading] = useState(false);
	// Separate from `loading`, which flips on the first traffic page — long before
	// the board itself is in. Replay snapshots the timeline, so it needs to know
	// when the task arm has actually arrived, not when the screen stopped spinning.
	const [tasksLoading, setTasksLoading] = useState(true);
	const [error, setError] = useState(false);
	const [revision, setRevision] = useState(0);
	const [limit, setLimit] = useState(500);
	const reload = useCallback(() => setRevision(value => value + 1), []);
	const [tick, setTick] = useState(0);
	useEffect(() => subscribeTraffic(() => setTick(value => value + 1)), []);
	useEffect(() => {
		let cancelled = false;
		const loadThrough = requestedCutoff ?? Date.now() - 24 * 60 * 60 * 1000;
		const updated = new Map<string, Task | null>();
		function onUpdate(event: Event) {
			const { task } = (event as CustomEvent<{ task: Task }>).detail;
			const key = endpointKey(task.projectId, task.id);
			updated.set(key, task);
			setTasks(current => [...current.filter(item => endpointKey(item.projectId, item.id) !== key), task]);
		}
		function onRemove(event: Event) {
			const { projectId, taskId } = (event as CustomEvent<{ projectId: string; taskId: string }>).detail;
			const key = endpointKey(projectId, taskId);
			updated.set(key, null);
			setTasks(current => current.filter(task => endpointKey(task.projectId, task.id) !== key));
		}
		window.addEventListener("rpc:taskUpdated", onUpdate);
		window.addEventListener("rpc:taskRemoved", onRemove);
		window.addEventListener("rpc:projectUpdated", reload);
		setLoading(true);
		setTasksLoading(true);
		setHistoryLoading(cutoff !== undefined && Number.isFinite(cutoff));
		setError(false);
		async function loadProjectTraffic(projectId: string) {
			let pageLimit = limit;
			let previousCount = -1;
			while (!cancelled) {
				await loadTraffic(projectId, pageLimit);
				if (cancelled) return;
				setLoading(false);
				const page = getTrafficState(projectId);
				const oldest = page.rows.reduce((minimum, row) => {
					const at = Date.parse(row.at);
					return Number.isFinite(at) ? Math.min(minimum, at) : minimum;
				}, Infinity);
				if (page.error || !page.hasMore || oldest <= loadThrough || page.rows.length <= previousCount) return;
				previousCount = page.rows.length;
				pageLimit = Math.max(pageLimit * 2, page.rows.length + 500);
			}
		}
		void (async () => {
			try {
				const allProjects = await api.request.getProjects();
				const visible = allProjects.filter(project => !isLocked(project.id) && !isLocked(project));
				if (cancelled) return;
				setProjects(visible);
				const taskLoads = visible.map(project => api.request.getTasks({ projectId: project.id, finishedTasks: "card-and-moves" }).then(loaded => {
					if (cancelled) return;
					const snapshot = loaded.filter(task => !updated.has(endpointKey(task.projectId, task.id)));
					const pushed = [...updated.values()].filter((task): task is Task => task !== null && task.projectId === project.id);
					setTasks(current => [...current.filter(task => task.projectId !== project.id), ...snapshot, ...pushed]);
					setLoading(false);
				}).catch(() => { if (!cancelled) setError(true); }));
				// Announced as soon as the board is in, without waiting for traffic
				// paging: the two arms load independently and replay only needs this one.
				void Promise.allSettled(taskLoads).then(() => { if (!cancelled) setTasksLoading(false); });
				await Promise.allSettled([...visible.map(project => loadProjectTraffic(project.id)), ...taskLoads]);
			} catch { if (!cancelled) setError(true); }
			finally { if (!cancelled) { setLoading(false); setTasksLoading(false); setHistoryLoading(false); } }
		})();
		return () => {
			cancelled = true;
			window.removeEventListener("rpc:taskUpdated", onUpdate);
			window.removeEventListener("rpc:taskRemoved", onRemove);
			window.removeEventListener("rpc:projectUpdated", reload);
		};
	}, [revision, limit, isLocked, reload, requestedCutoff]);
	const visibleProjects = useMemo(() => projects.filter(project => !isLocked(project.id) && !isLocked(project)), [projects, isLocked]);
	const pages = useMemo(() => visibleProjects.map(project => ({ projectId: project.id, page: getTrafficState(project.id) })), [visibleProjects, tick]);
	const rows = useMemo(() => pages.flatMap(({ page }) => page.rows).filter(row => !isLocked(row.fromProjectId) && !isLocked(row.toProjectId)).sort((a, b) => Date.parse(b.at) - Date.parse(a.at)), [pages, isLocked]);
	const firstContacts = useMemo(() => {
		const map = new Map<string, Map<string, number>>();
		for (const { projectId, page } of pages) {
			for (const [toId, senders] of Object.entries(page.firstContacts)) {
				const to = endpointKey(projectId, toId);
				let bucket = map.get(to);
				if (!bucket) {
					bucket = new Map();
					map.set(to, bucket);
				}
				for (const [fromId, at] of Object.entries(senders)) {
					const from = endpointKey(projectId, fromId);
					const prev = bucket.get(from);
					if (prev === undefined || at < prev) bucket.set(from, at);
				}
			}
		}
		return map;
	}, [pages]);
	const projectIds = new Set(visibleProjects.map(project => project.id));
	const retentionPage = pages.find(({ page }) => page.loaded)?.page;
	return { projects: visibleProjects, tasks: tasks.filter(task => projectIds.has(task.projectId)), rows, firstContacts, loading, historyLoading, tasksLoading,
		error: error || pages.some(({ page }) => page.error), hasMore: pages.some(({ page }) => page.hasMore), limit,
		oldestDay: pages.map(({ page }) => page.oldestDay).filter((day): day is string => !!day).sort()[0],
		// True only when every visible project's archive read has answered; a pending or failed one leaves its bound unknown.
		archiveBoundsKnown: !loading && pages.every(({ page }) => page.loaded && !page.error),
		// Until a first page has loaded the stored default says nothing about this install.
		retentionLoaded: !!retentionPage,
		retentionDays: retentionPage ? retentionPage.retentionDays : DEFAULT_LOG_RETENTION_DAYS,
		reload, loadMore: () => setLimit(value => pages.reduce((maximum, { page }) => Math.max(maximum, page.rows.length), value) + 500) };
}
