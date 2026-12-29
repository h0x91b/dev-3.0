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
 * waiting parent. No task is ever dropped, even if origins form a cycle.
 */
export function nestTiers(tiers: readonly SidebarTier[], parentIdOf: (taskId: string) => string | null): NestedSidebarTier[] {
	const tasks = tiers.flatMap((tier) => tier.tasks);
	const tierIndexOf = tiers.flatMap((tier, index) => tier.tasks.map(() => index));
	const flatIndex = new Map(tasks.map((task, index) => [task.id, index]));

	const listedParent = (taskId: string): string | null => {
		const seen = new Set([taskId]);
		let nearest: string | null = null;
		for (let id = parentIdOf(taskId); id; id = parentIdOf(id)) {
			// A corrupt origin loop: the task stays a root rather than vanish.
			if (seen.has(id)) return null;
			seen.add(id);
			if (nearest === null && flatIndex.has(id)) nearest = id;
		}
		return nearest;
	};

	const nodes = new Map<string, SidebarNode>(tasks.map((task) => [task.id, { task, children: [] }]));
	const roots: SidebarNode[] = [];
	for (const node of nodes.values()) {
		const parentId = listedParent(node.task.id);
		(parentId ? nodes.get(parentId)!.children : roots).push(node);
	}

	const leadIndex = new Map<SidebarNode, number>();
	const place = (node: SidebarNode): number => {
		const lead = Math.min(flatIndex.get(node.task.id)!, ...node.children.map(place));
		node.children.sort(byLead);
		leadIndex.set(node, lead);
		return lead;
	};
	const byLead = (a: SidebarNode, b: SidebarNode) => leadIndex.get(a)! - leadIndex.get(b)!;
	roots.forEach(place);
	roots.sort(byLead);

	return tiers.flatMap((tier, index) => {
		const tierNodes = roots.filter((root) => tierIndexOf[leadIndex.get(root)!] === index);
		if (tierNodes.length === 0) return [];
		const members = tierNodes.flatMap((node) => [node.task, ...descendants(node)]);
		const count = members.filter((task) => tierIndexOf[flatIndex.get(task.id)!] === index).length;
		return [{ ...tier, tasks: members, nodes: tierNodes, count }];
	});
}

/** Every task below a node, in render order. */
export function descendants(node: SidebarNode): Task[] {
	return node.children.flatMap((child) => [child.task, ...descendants(child)]);
}

/** The tasks on screen, in render order: a collapsed node hides everything below it. */
export function visibleTasks(nodes: readonly SidebarNode[], isCollapsed: (taskId: string) => boolean): Task[] {
	return nodes.flatMap((node) => [node.task, ...(isCollapsed(node.task.id) ? [] : visibleTasks(node.children, isCollapsed))]);
}
