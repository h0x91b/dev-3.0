import { WatchMemoryError, type WatchHoldOn } from "../../shared/task-watch-memory";
import {
	applyWatchMemory,
	readWatchMemoryOf,
	readWatchMemoryTarget,
	type WatchMemoryRequestOp,
	type WatchRefs,
} from "../task-watch-memory-service";
import type { Handler } from "./shared";

function readText(value: unknown, field: string): string | null | undefined {
	if (value === undefined || value === null) return value;
	if (typeof value !== "string") throw new WatchMemoryError(`${field} must be a string.`);
	return value;
}

/** The op off the wire. Anything malformed is refused, never guessed. */
export function readRequestOp(raw: unknown): WatchMemoryRequestOp {
	const op = (raw ?? {}) as Record<string, unknown>;
	switch (op.kind) {
		case "follow":
			return { kind: "follow", expectation: readText(op.expectation, "expectation") ?? undefined, nextAction: readText(op.nextAction, "nextAction") ?? undefined };
		case "unfollow":
		case "unsnooze":
		case "forget":
			return { kind: op.kind };
		case "set": {
			let hold: { on: WatchHoldOn; reason?: string } | null | undefined;
			if (op.hold === null) hold = null;
			else if (op.hold !== undefined) {
				const { on, reason } = op.hold as { on?: unknown; reason?: unknown };
				hold = { on: String(on) as WatchHoldOn, ...(readText(reason, "reason") ? { reason: reason as string } : {}) };
			}
			if (op.dependsOn !== undefined && op.dependsOn !== null && !(Array.isArray(op.dependsOn) && op.dependsOn.every((ref) => typeof ref === "string"))) {
				throw new WatchMemoryError("dependsOn must be a list of tasks.");
			}
			return {
				kind: "set",
				expectation: readText(op.expectation, "expectation"),
				nextAction: readText(op.nextAction, "nextAction"),
				nextCheck: readText(op.nextCheck, "nextCheck"),
				hold,
				dependsOn: op.dependsOn as string[] | null | undefined,
			};
		}
		case "snooze":
			return { kind: "snooze", until: readText(op.until, "until") ?? undefined };
		case "ack":
			if (op.all === true) return { kind: "ack", all: true };
			if (!Array.isArray(op.events)) throw new WatchMemoryError("events must be a list.");
			return {
				kind: "ack",
				events: op.events.map((event: { id?: unknown; version?: unknown }) => ({
					id: String(event?.id ?? ""),
					...(event?.version ? { version: String(event.version) } : {}),
				})),
			};
		default:
			throw new WatchMemoryError(`Unknown watch memory op "${String(op.kind)}".`);
	}
}

function readRefs(params: Record<string, unknown>): WatchRefs {
	return {
		parentRef: typeof params.parentTaskId === "string" ? params.parentTaskId : "",
		...(typeof params.taskId === "string" ? { targetRef: params.taskId } : {}),
		...(typeof params.projectId === "string" && params.projectId ? { targetProjectId: params.projectId } : {}),
		...(typeof params.sourceTaskId === "string" && params.sourceTaskId ? { requesterTaskId: params.sourceTaskId } : {}),
	};
}

export const taskWatchMemoryHandlers: Record<string, Handler> = {
	/** Read-only: with a target its record and overlay, without one the parent's whole memory. */
	"taskWatch.memory.get": async (params) => {
		const refs = readRefs(params);
		return refs.targetRef ? readWatchMemoryTarget(refs) : readWatchMemoryOf(refs.parentRef);
	},

	"taskWatch.memory.apply": async (params) => applyWatchMemory(readRefs(params), readRequestOp(params.op)),
};
