import type { Task } from "../../shared/types";
import type { SidebarTier } from "./sidebarTiers";

/** One task of the Active Tasks sidebar with the listed tasks it created under it. */
export interface SidebarNode {
	task: Task;
	children: SidebarNode[];
}

export interface NestedSidebarTier extends SidebarTier {
	nodes: SidebarNode[];
	/** Tasks that belong to this tier themselves, not the relatives a family brought along. */
	count: number;
}

/** Every task a root of its own tier: the flat list. */
export function flatTiers(tiers: readonly SidebarTier[]): NestedSidebarTier[] {
	return tiers.map((tier) => ({ ...tier, nodes: tier.tasks.map((task) => ({ task, children: [] })), count: tier.tasks.length }));
}

/**
 * Puts each task under its nearest ancestor that is in the list, skipping ones
 * that are not (finished, hidden, filtered out). A family sits where its most
 * urgent member would, so a child that needs the user is never buried under a
 * waiting parent. NEEDS YOU outranks even the headerless coordinators tier: a
 * coordinator leaves it while a task below it needs the user, or that task would
 * drop out of the NEEDS YOU count. No task is ever dropped, even if origins form a cycle.
 */
export function nestTiers(tiers: readonly SidebarTier[], parentIdOf: (taskId: string) => string | null): NestedSidebarTier[] {
	const tasks = tiers.flatMap((tier) => tier.tasks);
	const tierOf = new Map(tiers.flatMap((tier) => tier.tasks.map((task) => [task.id, tier] as const)));
	const byUrgency = [...tiers.filter((tier) => tier.kind === "needs-you"), ...tiers.filter((tier) => tier.kind !== "needs-you")]
		.flatMap((tier) => tier.tasks);
	const urgencyRank = new Map(byUrgency.map((task, index) => [task.id, index]));

	const listedParent = (taskId: string): string | null => {
		const seen = new Set([taskId]);
		let nearest: string | null = null;
		for (let id = parentIdOf(taskId); id; id = parentIdOf(id)) {
			// A corrupt origin loop: the task stays a root rather than vanish.
			if (seen.has(id)) return null;
			seen.add(id);
			if (nearest === null && urgencyRank.has(id)) nearest = id;
		}
		return nearest;
	};

	const nodes = new Map<string, SidebarNode>(tasks.map((task) => [task.id, { task, children: [] }]));
	const roots: SidebarNode[] = [];
	for (const node of nodes.values()) {
		const parentId = listedParent(node.task.id);
		(parentId ? nodes.get(parentId)!.children : roots).push(node);
	}

	const leadRank = new Map<SidebarNode, number>();
	const place = (node: SidebarNode): number => {
		const lead = Math.min(urgencyRank.get(node.task.id)!, ...node.children.map(place));
		node.children.sort(byLead);
		leadRank.set(node, lead);
		return lead;
	};
	const byLead = (a: SidebarNode, b: SidebarNode) => leadRank.get(a)! - leadRank.get(b)!;
	roots.forEach(place);
	roots.sort(byLead);

	return tiers.flatMap((tier) => {
		const tierNodes = roots.filter((root) => tierOf.get(byUrgency[leadRank.get(root)!].id) === tier);
		if (tierNodes.length === 0) return [];
		const members = tierNodes.flatMap((node) => [node.task, ...descendants(node)]);
		const count = members.filter((task) => tierOf.get(task.id) === tier).length;
		return [{ ...tier, tasks: members, nodes: tierNodes, count }];
	});
}

/** Every task below a node, in render order. */
export function descendants(node: SidebarNode): Task[] {
	return node.children.flatMap((child) => [child.task, ...descendants(child)]);
}

/** The parents, at any level, of the tasks that match: the ones that must stay unfolded to show them. */
export function parentsHolding(nodes: readonly SidebarNode[], matches: (task: Task) => boolean): string[] {
	return nodes.flatMap((node) => (descendants(node).some(matches) ? [node.task.id, ...parentsHolding(node.children, matches)] : []));
}

/** The tasks on screen, in render order: a collapsed node hides everything below it. */
export function visibleTasks(nodes: readonly SidebarNode[], isCollapsed: (taskId: string) => boolean): Task[] {
	return nodes.flatMap((node) => [node.task, ...(isCollapsed(node.task.id) ? [] : visibleTasks(node.children, isCollapsed))]);
}
