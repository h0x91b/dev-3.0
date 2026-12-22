/**
 * Each task's skill suggestions: one list per task, read when its chat opens, again every hour while the chat is on
 * screen, and at once on `/reload-skills`. Only the mounted composer keeps a timer, so a closed chat never polls;
 * a list that came due meanwhile is read when its chat, the window or the connection comes back. See
 * `decisions/2026/12/22/harness-skill-list-refresh.md`.
 */
import { useEffect, useSyncExternalStore } from "react";
import { harnessOwnerTaskId } from "../../shared/harness-chats";
import type { AgentSkillInfo } from "../../shared/types";
import { RPC_STATUS_EVENT } from "../diagnostics";
import { api } from "../rpc";

export const SKILL_LIST_MAX_AGE_MS = 60 * 60_000;
/** After a failed read, and the longest one timer sleeps: a laptop's sleep stops timers, not the clock. */
const RETRY_MS = 60_000;
/** Tasks whose list is kept; the oldest goes first. */
const MAX_TASKS = 20;
const NO_SKILLS: readonly AgentSkillInfo[] = [];

interface TaskSkills {
	scope: string | null;
	skills: readonly AgentSkillInfo[];
	/** When the newest settled read began, and whether it succeeded. */
	readAt: number | null;
	failed: boolean;
	/** The newest request's number: an answer to an older one is dropped. */
	request: number;
	pending: Promise<SkillReload> | null;
}

export type SkillReload =
	| { outcome: "done"; count: number; added: string[]; removed: string[]; changed: string[] }
	/** The last good list stays, unless its scope is gone. */
	| { outcome: "failed"; error: string }
	/** A newer reload was asked for meanwhile, and that one answers. */
	| { outcome: "superseded" };

const tasks = new Map<string, TaskSkills>();
const listeners = new Set<() => void>();
const taskKey = (projectId: string, taskId: string) => `${projectId}\u0000${harnessOwnerTaskId(taskId)}`;

function entryOf(key: string): TaskSkills {
	const entry = tasks.get(key) ?? { scope: null, skills: NO_SKILLS, readAt: null, failed: false, request: 0, pending: null };
	tasks.delete(key);
	tasks.set(key, entry);
	while (tasks.size > MAX_TASKS) tasks.delete(tasks.keys().next().value as string);
	return entry;
}

const skillKey = (skill: AgentSkillInfo) => `${skill.source}\u0000${skill.name}`;

function compare(before: readonly AgentSkillInfo[], after: readonly AgentSkillInfo[]) {
	const old = new Map(before.map((skill) => [skillKey(skill), skill]));
	const now = new Set(after.map(skillKey));
	return {
		added: after.filter((skill) => !old.has(skillKey(skill))).map((skill) => skill.name),
		removed: before.filter((skill) => !now.has(skillKey(skill))).map((skill) => skill.name),
		changed: after.filter((skill) => old.has(skillKey(skill)) && old.get(skillKey(skill))?.description !== skill.description).map((skill) => skill.name),
	};
}

function read(projectId: string, taskId: string): Promise<SkillReload> {
	const entry = entryOf(taskKey(projectId, taskId));
	const request = ++entry.request;
	const startedAt = Date.now();
	const settle = (failed: boolean) => {
		entry.pending = null;
		entry.failed = failed;
		entry.readAt = startedAt;
	};
	const show = (skills: readonly AgentSkillInfo[]) => {
		entry.skills = skills;
		for (const listener of listeners) listener();
	};
	const pending = Promise.resolve()
		.then(() => api.request.listHarnessSkills({ projectId, taskId: harnessOwnerTaskId(taskId) }))
		.then(
			(list): SkillReload => {
				if (entry.request !== request) return { outcome: "superseded" };
				settle(list.skills === null);
				const sameScope = entry.scope === list.scope;
				entry.scope = list.scope;
				if (list.skills === null) {
					if (!sameScope && entry.skills.length) show(NO_SKILLS);
					return { outcome: "failed", error: list.error ?? "" };
				}
				const diff = compare(entry.skills, list.skills);
				// The same array while nothing changed: an hourly read re-renders nobody.
				if (diff.added.length || diff.removed.length || diff.changed.length) show(list.skills);
				return { outcome: "done", count: list.skills.length, ...diff };
			},
			(err): SkillReload => {
				if (entry.request !== request) return { outcome: "superseded" };
				settle(true);
				return { outcome: "failed", error: String((err as Error)?.message ?? err) };
			},
		);
	entry.pending = pending;
	return pending;
}

/** Milliseconds until the list is due; 0 when it was never read, is overdue, or the clock went back past it. */
function dueIn(entry: TaskSkills | undefined): number {
	if (!entry || entry.readAt === null) return 0;
	const age = Date.now() - entry.readAt;
	return age < 0 ? 0 : Math.max(0, (entry.failed ? RETRY_MS : SKILL_LIST_MAX_AGE_MS) - age);
}

/** `/reload-skills`: reads now, whatever the list's age. A read already on its way may predate the user's edit, so it is replaced. */
export function reloadHarnessSkills(projectId: string, taskId: string): Promise<SkillReload> {
	return read(projectId, taskId);
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

/** The open chat's skills, kept no older than an hour while it is on screen. */
export function useHarnessSkills(projectId: string, taskId: string): readonly AgentSkillInfo[] {
	const key = taskKey(projectId, taskId);
	useEffect(() => {
		let timer: ReturnType<typeof setTimeout> | undefined;
		let live = true;
		const check = () => {
			clearTimeout(timer);
			if (!live || document.visibilityState === "hidden") return;
			const entry = tasks.get(key);
			const wait = dueIn(entry);
			if (wait > 0) timer = setTimeout(check, Math.min(wait, RETRY_MS));
			else void (entry?.pending ?? read(projectId, taskId)).then(check);
		};
		const onStatus = (event: Event) => (event as CustomEvent<{ state: string }>).detail?.state === "connected" && check();
		check();
		document.addEventListener("visibilitychange", check);
		window.addEventListener("focus", check);
		window.addEventListener(RPC_STATUS_EVENT, onStatus);
		return () => {
			live = false;
			clearTimeout(timer);
			document.removeEventListener("visibilitychange", check);
			window.removeEventListener("focus", check);
			window.removeEventListener(RPC_STATUS_EVENT, onStatus);
		};
	}, [key, projectId, taskId]);
	return useSyncExternalStore(subscribe, () => tasks.get(key)?.skills ?? NO_SKILLS);
}

/** Tests start from an empty store. */
export function _resetSkillList(): void {
	tasks.clear();
}
