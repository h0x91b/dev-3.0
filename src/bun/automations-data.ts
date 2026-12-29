import { mkdir, readFile } from "node:fs/promises";
import { liveProjectDataDir } from "./project-storage-live";
import type { Automation, AutomationAgentChoice, AutomationDraft, AutomationRun, AutomationRunOutcome, Project } from "../shared/types";
import { isDev3Variant, parseDev3ConfigId } from "../shared/dev3-agent";
import { MAX_AUTOMATION_RUNS_KEPT } from "../shared/types";
import { RRuleParseError, isValidTimezone, nextOccurrence, parseRRule } from "../shared/rrule";
import { atomicWriteFile } from "./atomic-write";
import { withFileLock } from "./file-lock";
import { createLogger } from "./logger";
import { OWN_AGENT_FULL_NAME } from "../shared/own-agent-name";

const log = createLogger("automations-data");

/**
 * Automations live in `<project data dir>/automations.json` — a NEW sibling
 * of tasks.json (the rule-5 additive parallel-path pattern from AGENTS.md):
 * older app versions never read the file, nothing existing is moved or renamed.
 */
export function automationsFile(project: Project): string {
	return `${liveProjectDataDir(project)}/automations.json`;
}

export class AutomationValidationError extends Error {
	override name = "AutomationValidationError";
}

/** Validate draft fields that are present; throws {@link AutomationValidationError}. */
export function validateAutomationDraft(draft: Partial<AutomationDraft>): void {
	if (draft.name !== undefined && !draft.name.trim()) {
		throw new AutomationValidationError("Automation name must not be empty");
	}
	if (draft.prompt !== undefined && !draft.prompt.trim()) {
		throw new AutomationValidationError("Automation prompt must not be empty");
	}
	if (draft.rrule !== undefined) {
		try {
			parseRRule(draft.rrule);
		} catch (err) {
			if (err instanceof RRuleParseError) throw new AutomationValidationError(`Invalid schedule: ${err.message}`);
			throw err;
		}
	}
	if (draft.timezone !== undefined && !isValidTimezone(draft.timezone)) {
		throw new AutomationValidationError(`Invalid timezone: "${draft.timezone}" (use an IANA name like Europe/Berlin)`);
	}
	if (draft.catchUp !== undefined && draft.catchUp !== "skip" && draft.catchUp !== "runOnce") {
		throw new AutomationValidationError(`Invalid catch-up policy: "${draft.catchUp}" (skip | runOnce)`);
	}
	if (isDev3Variant(draft) && !parseDev3ConfigId(draft.configId)) {
		throw new AutomationValidationError(`Select a mode for ${OWN_AGENT_FULL_NAME.en} (dev3-never-ask | dev3-ask-changes, optionally with |model=<provider>/<id>)`);
	}
}

/** The agent choice a draft carries, or null when it leaves the stored one alone. */
function agentChoiceOf(draft: Partial<AutomationDraft>): AutomationAgentChoice | null {
	if (draft.agentId === undefined) return null;
	return {
		agentId: draft.agentId,
		configId: draft.configId ?? null,
		defaultAgent: draft.agentId === null && draft.defaultAgent === "launch" ? "launch" : undefined,
		launch: draft.agentId !== null && draft.launch?.agentId === draft.agentId ? draft.launch : undefined,
		apiKeyAccountId: draft.apiKeyAccountId || undefined,
		defaultAccountId: draft.defaultAccountId || undefined,
	};
}

/** A preset changed on its own keeps the agent and its account, never the consent to spend an API key on something else. */
function presetChange(draft: Partial<AutomationDraft>): Partial<AutomationAgentChoice> {
	return draft.agentId === undefined && draft.configId !== undefined ? { configId: draft.configId, apiKeyAccountId: undefined } : {};
}

/** Compute the persisted nextRunAt for an automation (null when disabled). */
export function computeNextRunAt(automation: Pick<Automation, "rrule" | "timezone" | "enabled" | "createdAt">, after: Date = new Date()): string | null {
	if (!automation.enabled) return null;
	try {
		const spec = parseRRule(automation.rrule);
		const next = nextOccurrence(spec, after, automation.timezone, new Date(automation.createdAt));
		return next ? next.toISOString() : null;
	} catch (err) {
		log.warn("computeNextRunAt failed (rule unparseable)", { rrule: automation.rrule, error: String(err) });
		return null;
	}
}

async function rawLoadAutomations(project: Project): Promise<Automation[]> {
	const file = automationsFile(project);
	try {
		const items = JSON.parse(await readFile(file, "utf8")) as Automation[];
		for (const a of items) {
			if ((a as any).runs === undefined) a.runs = [];
			if ((a as any).catchUp === undefined) a.catchUp = "skip";
			if ((a as any).enabled === undefined) a.enabled = true;
			if ((a as any).nextRunAt === undefined) a.nextRunAt = null;
			if ((a as any).agentId === undefined) a.agentId = null;
			if ((a as any).configId === undefined) a.configId = null;
		}
		return items;
	} catch (err: any) {
		if (err.code === "ENOENT") return [];
		log.error("Failed to load automations", { projectId: project.id, error: String(err) });
		return [];
	}
}

async function rawSaveAutomations(project: Project, items: Automation[]): Promise<void> {
	const file = automationsFile(project);
	const dir = file.slice(0, file.lastIndexOf("/"));
	await mkdir(dir, { recursive: true });
	await atomicWriteFile(file, JSON.stringify(items, null, 2));
}

export async function loadAutomations(project: Project): Promise<Automation[]> {
	return rawLoadAutomations(project);
}

export async function getAutomation(project: Project, automationId: string): Promise<Automation> {
	const items = await rawLoadAutomations(project);
	const found = items.find((a) => a.id === automationId || a.id.startsWith(automationId));
	if (!found) throw new Error(`Automation not found: ${automationId}`);
	return found;
}

export async function addAutomation(project: Project, draft: AutomationDraft): Promise<Automation> {
	validateAutomationDraft(draft);
	if (!draft.name?.trim()) throw new AutomationValidationError("Automation name is required");
	if (!draft.prompt?.trim()) throw new AutomationValidationError("Automation prompt is required");
	if (!draft.rrule) throw new AutomationValidationError("Automation schedule (rrule) is required");
	if (!draft.timezone) throw new AutomationValidationError("Automation timezone is required");

	const file = automationsFile(project);
	return withFileLock(file, async () => {
		const items = await rawLoadAutomations(project);
		const now = new Date().toISOString();
		const automation: Automation = {
			id: crypto.randomUUID(),
			projectId: project.id,
			name: draft.name.trim(),
			prompt: draft.prompt,
			rrule: draft.rrule,
			timezone: draft.timezone,
			agentId: null,
			configId: null,
			...agentChoiceOf(draft),
			enabled: draft.enabled ?? true,
			catchUp: draft.catchUp ?? "skip",
			...(draft.selfCompletion === true ? { selfCompletion: true } : {}),
			createdAt: now,
			updatedAt: now,
			nextRunAt: null,
			runs: [],
		};
		automation.nextRunAt = computeNextRunAt(automation);
		items.push(automation);
		await rawSaveAutomations(project, items);
		log.info("Automation created", { projectId: project.id, automationId: automation.id, name: automation.name, nextRunAt: automation.nextRunAt });
		return automation;
	});
}

export async function updateAutomation(
	project: Project,
	automationId: string,
	updates: Partial<AutomationDraft>,
): Promise<Automation> {
	validateAutomationDraft(updates);
	const file = automationsFile(project);
	return withFileLock(file, async () => {
		const items = await rawLoadAutomations(project);
		const idx = items.findIndex((a) => a.id === automationId);
		if (idx === -1) throw new Error(`Automation not found: ${automationId}`);
		const prev = items[idx];
		const next: Automation = {
			...prev,
			...(updates.name !== undefined ? { name: updates.name.trim() } : {}),
			...(updates.prompt !== undefined ? { prompt: updates.prompt } : {}),
			...(updates.rrule !== undefined ? { rrule: updates.rrule } : {}),
			...(updates.timezone !== undefined ? { timezone: updates.timezone } : {}),
			...agentChoiceOf(updates),
			...presetChange(updates),
			...(updates.enabled !== undefined ? { enabled: updates.enabled } : {}),
			...(updates.catchUp !== undefined ? { catchUp: updates.catchUp } : {}),
			...(updates.selfCompletion !== undefined ? { selfCompletion: updates.selfCompletion === true } : {}),
			updatedAt: new Date().toISOString(),
		};
		const scheduleChanged = next.rrule !== prev.rrule || next.timezone !== prev.timezone || next.enabled !== prev.enabled;
		if (scheduleChanged) next.nextRunAt = computeNextRunAt(next);
		items[idx] = next;
		await rawSaveAutomations(project, items);
		log.info("Automation updated", { projectId: project.id, automationId, nextRunAt: next.nextRunAt });
		return next;
	});
}

export async function deleteAutomation(project: Project, automationId: string): Promise<void> {
	const file = automationsFile(project);
	return withFileLock(file, async () => {
		const items = await rawLoadAutomations(project);
		const filtered = items.filter((a) => a.id !== automationId);
		if (filtered.length === items.length) throw new Error(`Automation not found: ${automationId}`);
		await rawSaveAutomations(project, filtered);
		log.info("Automation deleted", { projectId: project.id, automationId });
	});
}

/**
 * Append run entries (newest first, capped) and/or advance nextRunAt — the one
 * mutator the scheduler uses. Runs under the file lock so a concurrent CRUD
 * edit from the UI can never be lost.
 */
export async function recordAutomationRuns(
	project: Project,
	automationId: string,
	runs: AutomationRun[],
	updates?: { nextRunAt?: string | null; defaultAccountId?: string },
): Promise<Automation> {
	const file = automationsFile(project);
	return withFileLock(file, async () => {
		const items = await rawLoadAutomations(project);
		const idx = items.findIndex((a) => a.id === automationId);
		if (idx === -1) throw new Error(`Automation not found: ${automationId}`);
		const prev = items[idx];
		items[idx] = {
			...prev,
			runs: [...runs, ...prev.runs].slice(0, MAX_AUTOMATION_RUNS_KEPT),
			...(updates && "nextRunAt" in updates ? { nextRunAt: updates.nextRunAt ?? null } : {}),
			...(updates?.defaultAccountId ? { defaultAccountId: updates.defaultAccountId } : {}),
			updatedAt: new Date().toISOString(),
		};
		await rawSaveAutomations(project, items);
		return items[idx];
	});
}

/** What keeps a run from starting: two blocks with one key are the same news. */
const blockKey = ({ block }: AutomationRun): string => `${block?.reason}|${block?.taskId ?? ""}`;

/**
 * Records a scheduled run that did not start. A cause that already stopped the one before it is counted on that entry,
 * so an hourly automation neither alerts every hour nor pushes its real runs out of the history. Returns whether it is news.
 */
export async function recordBlockedRun(project: Project, automationId: string, run: AutomationRun): Promise<boolean> {
	const file = automationsFile(project);
	return withFileLock(file, async () => {
		const items = await rawLoadAutomations(project);
		const automation = items.find((a) => a.id === automationId);
		if (!automation) throw new Error(`Automation not found: ${automationId}`);
		const last = automation.runs.find((each) => each.status !== "missed" && !each.manual);
		const repeated = last?.status === "blocked" && blockKey(last) === blockKey(run) ? last : null;
		const entry = repeated ? { ...run, repeats: (repeated.repeats ?? 1) + 1 } : run;
		automation.runs = [entry, ...automation.runs.filter((each) => each !== repeated)].slice(0, MAX_AUTOMATION_RUNS_KEPT);
		automation.updatedAt = new Date().toISOString();
		await rawSaveAutomations(project, items);
		return !repeated;
	});
}

/** Stores how runs went, by task id. A finished run is settled for good. Returns whether anything changed. */
export async function recordRunOutcomes(project: Project, outcomes: ReadonlyMap<string, AutomationRunOutcome>): Promise<boolean> {
	if (outcomes.size === 0) return false;
	const file = automationsFile(project);
	return withFileLock(file, async () => {
		const items = await rawLoadAutomations(project);
		let changed = false;
		for (const run of items.flatMap((automation) => automation.runs)) {
			const outcome = run.taskId ? outcomes.get(run.taskId) : undefined;
			if (!outcome || !run.outcome || run.outcome.state === "finished" || JSON.stringify(run.outcome) === JSON.stringify(outcome)) continue;
			run.outcome = outcome;
			changed = true;
		}
		if (changed) await rawSaveAutomations(project, items);
		return changed;
	});
}
