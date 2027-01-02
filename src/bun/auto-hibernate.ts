import type { AutoHibernateSuggestion, HibernateSuggestionAction } from "../shared/auto-hibernate";
import { hasSoleLiveAgent, readAutoHibernateOutputAt } from "./auto-hibernate-activity";
import { AutoHibernateScheduler } from "./auto-hibernate-scheduler";
import { loadAutoHibernateSnoozes, saveAutoHibernateSnoozes } from "./auto-hibernate-snoozes";
import * as data from "./data";
import { loadSettings } from "./settings";
import { dispatchGuardedLifecycleEvent } from "./lifecycle/service";
import { confirmAutoHibernate } from "./auto-hibernate-guard";
import { discoverPeerSockets } from "./instance-broadcast";
import { createLogger } from "./logger";
import { readAllFootprints } from "./memory-footprint";
import { PressureHibernation } from "./pressure-hibernation";
import { setMemorySampleListener } from "./resource-monitor";
import { traceJob } from "./stall-breadcrumbs";
import { getPushMessage } from "./rpc-handlers/shared";

const log = createLogger("auto-hibernate");
let timer: ReturnType<typeof setInterval> | null = null;
let scheduler: AutoHibernateScheduler | null = null;

export function startAutoHibernate(): void {
	if (timer) return;
	const pressure = new PressureHibernation({
		// Beside another dev3 app no task can be proven idle, and both would ask about the same ones.
		enabled: async () => discoverPeerSockets().length === 0 && (await loadSettings()).memoryPressureHibernate !== false,
		outputAt: readAutoHibernateOutputAt,
		hasSoleLiveAgent,
		footprints: readAllFootprints,
		hibernate: async (project, task, confirm) => {
			let agreed = false;
			// The user picked this task by hand, so it ends like a manual Hibernate, worktree processes included.
			const updated = await dispatchGuardedLifecycleEvent(project.id, task.id, { type: "hibernateRequested" },
				async current => (agreed = await confirm(current)));
			if (agreed && updated.hibernated) log.info("Hibernated task under memory pressure", { taskId: task.id });
			return agreed && !!updated.hibernated;
		},
		report: relief => getPushMessage()?.("memoryPressureRelief", relief),
		onError: error => log.warn("Memory pressure suggestion failed", { error: String(error) }),
		now: Date.now,
	});
	setMemorySampleListener(sample => pressure.observe(sample));
	scheduler = new AutoHibernateScheduler({
		pressure,
		minutes: async () => (await loadSettings()).autoHibernateMinutes,
		confirmMinutes: async () => (await loadSettings()).autoHibernateConfirmMinutes,
		changed: suggestion => getPushMessage()?.("autoHibernateSuggestionChanged", { suggestion }),
		tasks: async () => {
			const projects = [...await data.loadProjects(), ...await data.loadVirtualProjects()];
			return (await Promise.all(projects.map(async project =>
				(await data.loadTasks(project)).map(task => ({ project, task })),
			))).flat();
		},
		outputAt: readAutoHibernateOutputAt,
		hasSoleLiveAgent,
		hibernate: async (project, task, inactivity, timed, authorized) => {
			const updated = await dispatchGuardedLifecycleEvent(project.id, task.id,
				{ type: "hibernateRequested", inactivity }, async current => authorized() && await confirmAutoHibernate(current, inactivity) && authorized());
			if (updated.hibernated) {
				log.info("Hibernated inactive task", { taskId: task.id });
				if (timed) getPushMessage()?.("taskAutoHibernated", { projectId: project.id, taskId: task.id });
			}
		},
		loadSnoozes: loadAutoHibernateSnoozes,
		saveSnoozes: saveAutoHibernateSnoozes,
		onError: error => log.warn("Inactivity check failed", { error: String(error) }),
		now: Date.now,
	});
	timer = setInterval(() => { void traceJob("hibernate check", async () => scheduler?.tick()); }, 30_000);
	timer.unref?.();
}

export function stopAutoHibernate(): void {
	setMemorySampleListener(null);
	scheduler?.stop();
	scheduler = null;
	if (timer) clearInterval(timer);
	timer = null;
}

export function getAutoHibernateSuggestion(): AutoHibernateSuggestion | null {
	return scheduler?.getSuggestion() ?? null;
}

export async function presentAutoHibernateSuggestion(id: string): Promise<void> {
	await scheduler?.present(id);
}

export async function respondAutoHibernateSuggestion(params: { id: string; action: HibernateSuggestionAction; taskIds: string[] }): Promise<void> {
	await scheduler?.respond(params);
}
