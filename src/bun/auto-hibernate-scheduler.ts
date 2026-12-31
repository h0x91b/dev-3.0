import { autoHibernateStillIdle, canAutoHibernate, normalizeAutoHibernateConfirmMinutes, normalizeAutoHibernateMinutes, taskInactivityStateAt, type AutoHibernateSuggestion, type HibernateSuggestionAction, type HibernateSuggestionTask } from "../shared/auto-hibernate";
import type { Project, Task } from "../shared/types";
import type { AutoHibernateSnoozes } from "./auto-hibernate-snoozes";
import type { PressureHibernation } from "./pressure-hibernation";
import { lastAutoHibernatePolicyChange, lastTaskActivity, recordTaskActivity } from "./task-activity";

export interface AutoHibernateDependencies {
	minutes(): Promise<number | undefined>;
	confirmMinutes(): Promise<number | undefined>;
	tasks(): Promise<Array<{ project: Project; task: Task }>>;
	outputAt(task: Task): Promise<number | null>;
	hasSoleLiveAgent(task: Task): Promise<boolean>;
	hibernate(project: Project, task: Task, inactivity: { lastActivityAt: number; timeoutMinutes: number }, timed: boolean, authorized: () => boolean): Promise<void>;
	changed(suggestion: AutoHibernateSuggestion | null): void;
	loadSnoozes(): Promise<AutoHibernateSnoozes>;
	saveSnoozes(snoozes: AutoHibernateSnoozes): Promise<void>;
	onError(error: unknown): void;
	now(): number;
	/** Absent, only the inactivity timer suggests anything. */
	pressure?: PressureHibernation;
}

/** An unanswered memory-pressure suggestion gives way to a due inactivity one, which can act for an absent user. */
const PRESSURE_YIELD_MS = 10 * 60_000;

type Candidate = { project: Project; task: Task; lastActivityAt: number; timeoutMinutes: number };

export class AutoHibernateScheduler {
	private observed = new Map<string, number>();
	private snoozed: AutoHibernateSnoozes = new Map();
	private snoozesLoaded = false;
	private saving: Promise<void> = Promise.resolve();
	private minutes = 0;
	private confirmMinutes = 0;
	private policyRevision = lastAutoHibernatePolicyChange();
	private pendingPolicyRevision = 0;
	private pending: AutoHibernateSuggestion | null = null;
	private pressureOpenedAt = 0;
	private revision = 0;
	private checking: Promise<void> | null = null;
	private applying = false;
	private stopped = false;

	constructor(private readonly deps: AutoHibernateDependencies) {}

	getSuggestion(): AutoHibernateSuggestion | null {
		return this.pending ? { ...this.pending, tasks: this.pending.tasks.map(task => ({ ...task })) } : null;
	}

	stop(): void { this.stopped = true; this.setPending(null); }

	async present(id: string): Promise<void> {
		const pending = this.pending;
		if (!pending || pending.id !== id || pending.pressure || pending.held || pending.autoConfirmAt !== null) return;
		const minutes = normalizeAutoHibernateConfirmMinutes(await this.deps.confirmMinutes());
		if (this.pending !== pending || pending.held || pending.autoConfirmAt !== null || this.stopped) return;
		if (this.pendingPolicyRevision !== lastAutoHibernatePolicyChange() || minutes !== this.confirmMinutes) {
			this.setPending(null);
			return;
		}
		this.setPending({ ...pending, autoConfirmAt: this.deps.now() + minutes * 60_000 });
	}

	async respond(params: { id: string; action: HibernateSuggestionAction; taskIds: string[] }): Promise<void> {
		if (!this.pending || this.pending.id !== params.id || this.stopped) return;
		// Cancel an expiring countdown synchronously, before waiting on any probe.
		this.setPending({ ...this.pending, held: true, autoConfirmAt: null });
		if (params.action === "hold") return;
		if (params.action !== "hibernate") {
			const { tasks, pressure } = this.pending;
			// One "not now" answers both reasons to ask, or the other dialog would open right behind this one.
			const gate = this.deps.pressure?.gate;
			if (params.action === "dismiss") gate?.dismiss(this.deps.now());
			else if (pressure || gate?.due(this.deps.now())) gate?.snooze(this.deps.now());
			this.setPending(null);
			if (pressure) await this.cooldownIdle(tasks);
			else {
				for (const task of tasks) this.cooldown(task);
				await this.persistSnoozes();
			}
			return;
		}
		await this.checking;
		if (!this.pending || this.pending.id !== params.id || this.applying) return;
		if (this.pending.pressure) await this.applyPressure(params.taskIds);
		else await this.apply(params.taskIds, false);
	}

	async tick(): Promise<void> {
		if (this.checking || this.stopped || this.applying) return;
		this.checking = this.check();
		try { await this.checking; } finally { this.checking = null; }
	}

	private setPending(suggestion: AutoHibernateSuggestion | null): void {
		if (this.pending === suggestion) return;
		this.pending = suggestion;
		this.revision++;
		this.deps.pressure?.setOffered(!!suggestion?.pressure);
		this.deps.changed(this.getSuggestion());
	}

	private async candidates(): Promise<Candidate[]> {
		const policyRevision = lastAutoHibernatePolicyChange();
		const minutes = normalizeAutoHibernateMinutes(await this.deps.minutes());
		const confirmMinutes = normalizeAutoHibernateConfirmMinutes(await this.deps.confirmMinutes());
		if (policyRevision !== lastAutoHibernatePolicyChange()) {
			this.setPending(null);
			return [];
		}
		if (minutes !== this.minutes || confirmMinutes !== this.confirmMinutes || policyRevision !== this.policyRevision) {
			this.observed.clear();
			this.setPending(null);
		}
		this.minutes = minutes;
		this.confirmMinutes = confirmMinutes;
		this.policyRevision = policyRevision;
		if (!minutes) return [];
		if (!await this.loadSnoozes()) return [];
		let snoozesChanged = false;
		const seen = new Set<string>();
		const candidates: Candidate[] = [];
		for (const { project, task } of await this.deps.tasks()) {
			seen.add(task.id);
			if (!canAutoHibernate(task)) { this.observed.delete(task.id); continue; }
			try {
				const now = this.deps.now();
				// Use durable real activity on startup; unknown observations reset the clock.
				const since = this.observed.get(task.id) ?? taskInactivityStateAt(task);
				this.observed.set(task.id, since);
				const outputAt = await this.deps.outputAt(task);
				if (outputAt == null || !Number.isFinite(outputAt) || outputAt <= 0) {
					this.observed.set(task.id, now);
					continue;
				}
				recordTaskActivity(task.id, outputAt);
				const lastActivityAt = Math.max(since, lastTaskActivity(task.id), taskInactivityStateAt(task));
				const snoozed = this.snoozed.get(task.id);
				if (snoozed && lastActivityAt > snoozed.activityAt) {
					this.snoozed.delete(task.id);
					snoozesChanged = true;
				} else if (snoozed && now < snoozed.until) continue;
				// A false answer keeps the idle clock: one failed process probe must not cost a new window.
				if (now - lastActivityAt >= minutes * 60_000 && await this.deps.hasSoleLiveAgent(task)) {
					candidates.push({ project, task, lastActivityAt, timeoutMinutes: minutes });
				}
			} catch (error) {
				this.observed.set(task.id, this.deps.now());
				this.deps.onError(error);
			}
		}
		for (const id of this.observed.keys()) if (!seen.has(id)) this.observed.delete(id);
		const finishedAt = this.deps.now();
		for (const [id, snooze] of this.snoozed) {
			if (!seen.has(id) || finishedAt >= snooze.until) {
				this.snoozed.delete(id);
				snoozesChanged = true;
			}
		}
		if (snoozesChanged) void this.persistSnoozes();
		return candidates;
	}

	private async loadSnoozes(): Promise<boolean> {
		if (this.snoozesLoaded) return true;
		try {
			this.snoozed = await this.deps.loadSnoozes();
			this.snoozesLoaded = true;
		} catch (error) {
			this.deps.onError(error);
		}
		return this.snoozesLoaded;
	}

	private persistSnoozes(): Promise<void> {
		const snapshot = new Map(this.snoozed);
		this.saving = this.saving.then(() => this.deps.saveSnoozes(snapshot)).catch(error => this.deps.onError(error));
		return this.saving;
	}

	private async check(): Promise<void> {
		try {
			const revision = this.revision;
			const candidates = await this.candidates();
			if (this.stopped || revision !== this.revision) return;
			if (this.policyRevision !== lastAutoHibernatePolicyChange()) {
				this.setPending(null);
				return;
			}
			if (this.pending?.pressure) {
				await this.reviewPressure(this.pending, candidates);
				return;
			}
			if (this.pending) {
				const tasks = this.pending.tasks.filter(task => candidates.some(candidate =>
					candidate.task.id === task.taskId && candidate.project.id === task.projectId
					&& candidate.lastActivityAt <= task.lastActivityAt && candidate.timeoutMinutes === task.timeoutMinutes));
				if (tasks.length !== this.pending.tasks.length) this.setPending(tasks.length ? { ...this.pending, tasks } : null);
				if (this.pending && !this.pending.held && this.pending.autoConfirmAt !== null && this.deps.now() >= this.pending.autoConfirmAt) {
					await this.apply(this.pending.tasks.map(task => task.taskId), true);
					return;
				}
				// On screen it is the user's to answer; a waiting one is replaced by the fuller list.
				if (this.pending && (this.pending.held || this.pending.autoConfirmAt !== null)) return;
			}
			if (await this.offerPressure() || this.pending) return;
			if (candidates.length) this.offerInactive(candidates);
		} catch (error) {
			this.observed.clear();
			this.setPending(null);
			this.deps.onError(error);
		}
	}

	private offerInactive(candidates: Candidate[]): void {
		this.pendingPolicyRevision = this.policyRevision;
		this.setPending({
			id: crypto.randomUUID(), held: false, autoConfirmAt: null,
			tasks: candidates.map(({ project, task, lastActivityAt, timeoutMinutes }) => ({
				taskId: task.id, projectId: project.id, seq: task.seq, title: task.customTitle ?? task.title,
				projectName: project.name, lastActivityAt, timeoutMinutes,
			})),
		});
	}

	/** True when this check is over: a suggestion opened, or something changed while it was being prepared. */
	private async offerPressure(): Promise<boolean> {
		const pressure = this.deps.pressure;
		if (!pressure?.gate.due(this.deps.now()) || !await pressure.enabled()) return false;
		const revision = this.revision;
		const offer = await pressure.offer(await this.deps.tasks());
		if (this.stopped || revision !== this.revision || this.policyRevision !== lastAutoHibernatePolicyChange()) return true;
		if (!offer) return false;
		this.pendingPolicyRevision = this.policyRevision;
		this.pressureOpenedAt = this.deps.now();
		this.setPending({ id: crypto.randomUUID(), held: false, autoConfirmAt: null, ...offer });
		return true;
	}

	private async reviewPressure(offered: AutoHibernateSuggestion, inactive: Candidate[]): Promise<void> {
		const pressure = this.deps.pressure;
		if (!pressure || !await pressure.enabled()) return this.setPending(null);
		const board = await this.deps.tasks();
		const standing = new Set<string>();
		for (const task of offered.tasks) {
			const found = board.find(item => item.task.id === task.taskId && item.project.id === task.projectId);
			if (found && await pressure.stillStands(found.task, task)) standing.add(task.taskId);
		}
		const pending = this.pending;
		if (this.stopped || this.applying || pending?.id !== offered.id || !pending.pressure) return;
		// The user has it in hand, so it stays open even when the pressure is over.
		if (!pending.held && pressure.gate.cleared()) return this.setPending(null);
		if (!pending.held && inactive.length && this.deps.now() - this.pressureOpenedAt >= PRESSURE_YIELD_MS) {
			pressure.gate.snooze(this.deps.now());
			return this.offerInactive(inactive);
		}
		const tasks = pending.tasks.filter(task => standing.has(task.taskId));
		const level = pressure.gate.cleared() ? "normal" : pressure.gate.level() === "normal" ? pending.pressure.level : pressure.gate.level();
		if (tasks.length !== pending.tasks.length || level !== pending.pressure.level) {
			this.setPending(tasks.length ? { ...pending, tasks, pressure: { ...pending.pressure, level } } : null);
		}
	}

	private async applyPressure(taskIds: string[]): Promise<void> {
		const pending = this.pending;
		const pressure = this.deps.pressure;
		if (!pending || !pressure || this.applying || this.stopped) return;
		const consentRevision = this.pendingPolicyRevision;
		const authorized = () => !this.stopped && consentRevision === lastAutoHibernatePolicyChange() && this.pending?.id === pending.id;
		this.applying = true;
		let failure: unknown;
		try {
			const chosen = pending.tasks.filter(task => taskIds.includes(task.taskId));
			const { failed, error } = await pressure.hibernate(chosen, await this.deps.tasks(), authorized);
			failure = error;
			pressure.gate.snooze(this.deps.now());
			if (this.pending?.id === pending.id) this.setPending(failed.length && authorized() ? { ...pending, tasks: failed } : null);
			await this.cooldownIdle(pending.tasks.filter(task => !taskIds.includes(task.taskId)));
		} finally {
			this.applying = false;
		}
		if (failure) throw failure;
	}

	/** The timer must not ask again at once about tasks the user just left running. */
	private async cooldownIdle(tasks: HibernateSuggestionTask[]): Promise<void> {
		if (!this.minutes || !this.snoozesLoaded) return;
		const idle = tasks.filter(task => task.memory?.state === "idle");
		for (const task of idle) this.cooldown({ ...task, timeoutMinutes: this.minutes });
		if (idle.length) await this.persistSnoozes();
	}

	private cooldown(task: AutoHibernateSuggestion["tasks"][number]): void {
		this.snoozed.set(task.taskId, { until: this.deps.now() + task.timeoutMinutes * 60_000, activityAt: task.lastActivityAt });
	}

	private async apply(taskIds: string[], timed: boolean): Promise<void> {
		const pending = this.pending;
		if (!pending || this.applying || this.stopped) return;
		const consentRevision = this.pendingPolicyRevision;
		const selected = pending.tasks.filter(task => taskIds.includes(task.taskId));
		const completed = new Set<string>();
		let failed = false;
		let failure: unknown;
		let saved: Promise<void> | undefined;
		this.applying = true;
		try {
			const candidates = await this.candidates();
			for (const suggestion of selected) {
				const authorized = () => !this.stopped && consentRevision === lastAutoHibernatePolicyChange()
					&& this.pending?.id === pending.id && (!timed || !this.pending.held);
				if (!authorized()) break;
				const candidate = candidates.find(item => item.task.id === suggestion.taskId && item.project.id === suggestion.projectId);
				if (candidate && autoHibernateStillIdle(candidate.task, suggestion.lastActivityAt, suggestion.timeoutMinutes,
					this.minutes, candidate.lastActivityAt, this.deps.now())) {
					await this.deps.hibernate(candidate.project, candidate.task, suggestion, timed, authorized);
					if (!authorized()) break;
					this.observed.delete(candidate.task.id);
				}
				completed.add(suggestion.taskId);
			}
		} catch (error) {
			failed = true;
			failure = error;
			this.deps.onError(error);
		} finally {
			if (this.pending?.id === pending.id && consentRevision !== lastAutoHibernatePolicyChange()) {
				this.setPending(null);
			} else if (this.pending?.id === pending.id) {
				if (!timed) {
					const unselected = pending.tasks.filter(task => !taskIds.includes(task.taskId));
					for (const task of unselected) this.cooldown(task);
					if (unselected.length) saved = this.persistSnoozes();
				}
				const remaining = selected.filter(task => !completed.has(task.taskId));
				this.setPending(remaining.length && (failed || (timed && this.pending.held))
					? { ...this.pending, tasks: remaining, held: true, autoConfirmAt: null } : null);
			}
			this.applying = false;
		}
		await saved;
		if (failed && !timed) throw failure;
	}
}
