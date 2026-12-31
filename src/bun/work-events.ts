import { agentTelemetryId, TASK_SOURCES, type LaunchSource, type TaskSource, type WorkEvent } from "../shared/telemetry-agent";
import type { PermissionMode } from "../shared/types";
import { telemetryOptOutSync } from "./analytics-identity";
import { recordWorkHistory, syncWorkHistory } from "./work-history";

// Board writes must not depend on RPC. The host supplies the wake, never the event itself.
let wake: (() => void) | undefined;
export function onWorkAvailable(notify: () => void): void {
	wake = notify;
}

// The vocabulary is finite. Count identical events in memory so a large import cannot evict starts or firsts.
const pending = new Map<string, { event: WorkEvent; copies: number }>();
function enqueue(event: WorkEvent): void {
	const key = JSON.stringify(event);
	const entry = pending.get(key);
	if (entry) entry.copies++;
	else pending.set(key, { event, copies: 1 });
}

const modes = new Set<PermissionMode>(["default", "acceptEdits", "bypassPermissions", "dontAsk", "plan", "auto"]);
const actors = new Set<LaunchSource>(["person", "agent", "automation", "first_start"]);
const actor = (value: LaunchSource) => actors.has(value) ? value : "person";

type Work = Extract<WorkEvent, { name: "task_created" | "task_completed" | "agent_launched" }>;

function record(event: Work | { name: "project_added" }, source: LaunchSource): void {
	try {
		const firsts = recordWorkHistory(event.name, source);
		if (firsts === null) {
			pending.clear();
			return;
		}
		const empty = !pending.size;
		if (event.name !== "project_added") enqueue(event);
		for (const first of firsts) enqueue(first);
		if (empty && pending.size) wake?.();
	} catch {
		// Neither a failed consent read nor a disconnected window can fail a board write or launch.
	}
}

export function recordProjectAdded(): void {
	record({ name: "project_added" }, "person");
}

export function recordTaskCreated(by: LaunchSource, source: TaskSource): void {
	const created_by = actor(by);
	record({ name: "task_created", params: { created_by, source: TASK_SOURCES.includes(source) ? source : "standard" } }, created_by);
}

export function recordTaskCompleted(by: LaunchSource): void {
	const completed_by = actor(by);
	record({ name: "task_completed", params: { completed_by } }, completed_by);
}

export function recordAgentLaunch(agentId: string | null, source: LaunchSource, mode?: PermissionMode): void {
	if (!agentId) return; // No preset resolved: a plain shell.
	const launch_source = actor(source);
	record({ name: "agent_launched", params: {
		agent_name: agentTelemetryId(agentId),
		permission_mode: mode && modes.has(mode) ? mode : "default",
		launch_source,
	} }, launch_source);
}

/** Synchronous destructive read: even two windows handling the same wake cannot send twice. */
export function takeWorkEvents(): WorkEvent[] {
	if (telemetryOptOutSync() !== null) {
		pending.clear();
		return [];
	}
	const events: WorkEvent[] = [];
	for (const [key, entry] of pending) {
		while (entry.copies && events.length < 1000) {
			events.push(entry.event);
			entry.copies--;
		}
		if (!entry.copies) pending.delete(key);
		if (events.length === 1000) break;
	}
	if (pending.size) wake?.();
	return events.concat(syncWorkHistory());
}
