import { TERMINAL_STATUSES, laneKey, type Task } from "../../../shared/types";
import type { BoardColumn } from "../board-service";

/**
 * Lanes eligible to appear as pages in the narrow-viewport carousel.
 * Under Active visibility, empty terminal lanes (Completed, Cancelled) are
 * hidden because they are dead pages; a `status:` query or task that fills
 * one keeps it eligible. Tasks sitting in a valid custom column do not count
 * toward their underlying built-in status lane.
 */
export function eligibleCarouselLaneIds(
	lanes: readonly BoardColumn[],
	displayTasks: readonly Task[],
	visibility: "active" | "all",
): Set<string> {
	if (visibility !== "active") {
		return new Set(lanes.map(laneKey));
	}
	const validProjectColumns = new Set<string>();
	for (const slot of lanes) {
		if (slot.type !== "custom") continue;
		for (const member of slot.members) {
			validProjectColumns.add(`${member.projectId}::${member.columnId}`);
		}
	}
	const nonEmptyBuiltinStatuses = new Set<string>();
	for (const task of displayTasks) {
		if (task.customColumnId && validProjectColumns.has(`${task.projectId}::${task.customColumnId}`)) continue;
		nonEmptyBuiltinStatuses.add(task.status);
	}
	const eligible = new Set<string>();
	for (const slot of lanes) {
		if (slot.type === "builtin" && TERMINAL_STATUSES.includes(slot.status) && !nonEmptyBuiltinStatuses.has(slot.status)) {
			continue;
		}
		eligible.add(laneKey(slot));
	}
	return eligible;
}

/**
 * Lanes rendered by MobileBoardCarousel: eligible lanes the user has not
 * collapsed, falling back to all eligible lanes (or all lanes if none are
 * eligible) when a filter change leaves zero checked eligible lanes so the
 * board never disappears.
 */
export function selectCarouselLanes(
	lanes: readonly BoardColumn[],
	displayTasks: readonly Task[],
	visibility: "active" | "all",
	isUserCollapsed: (colId: string) => boolean,
): BoardColumn[] {
	const eligibleIds = eligibleCarouselLaneIds(lanes, displayTasks, visibility);
	const eligible = lanes.filter((slot) => eligibleIds.has(laneKey(slot)));
	const visible = eligible.filter((slot) => !isUserCollapsed(laneKey(slot)));
	if (visible.length > 0) return visible;
	return eligible.length > 0 ? eligible : [...lanes];
}
