import { describe, expect, it } from "vitest";
import type { Task } from "../../../shared/types";
import { getAdjacentAliveVariant, getAliveVariants, selectVariantDots } from "../variantGroups";

function makeVariant(index: number, status: Task["status"] = "in-progress"): Task {
	return {
		id: `variant-${index}`,
		seq: 100,
		projectId: "project-1",
		title: `Variant ${index}`,
		description: "",
		status,
		baseBranch: "main",
		worktreePath: `/tmp/variant-${index}`,
		branchName: `variant-${index}`,
		groupId: "group-1",
		variantIndex: index,
		agentId: "builtin-claude",
		configId: "claude-auto",
		createdAt: "2026-01-01T00:00:00.000Z",
		updatedAt: "2026-01-01T00:00:00.000Z",
	};
}

describe("variant group utilities", () => {
	it("always includes the current variant even when it is not among the lowest indexes", () => {
		const variants = [makeVariant(1), makeVariant(2), makeVariant(3), makeVariant(4), makeVariant(5)];
		expect(selectVariantDots(variants, "variant-4").map((variant) => variant.variantIndex)).toEqual([1, 2, 4]);
	});

	it("filters the cycle ring to alive variants and keeps variant order", () => {
		const variants = [
			makeVariant(3, "completed"),
			makeVariant(1),
			makeVariant(4),
			makeVariant(2, "cancelled"),
		];
		expect(getAliveVariants(variants).map((variant) => variant.variantIndex)).toEqual([1, 4]);
		expect(getAdjacentAliveVariant(variants, "variant-1", 1)?.variantIndex).toBe(4);
		expect(getAdjacentAliveVariant(variants, "variant-1", -1)?.variantIndex).toBe(4);
	});

	it("wraps next and previous across the alive ring", () => {
		const variants = [makeVariant(1), makeVariant(2), makeVariant(3)];
		expect(getAdjacentAliveVariant(variants, "variant-3", 1)?.variantIndex).toBe(1);
		expect(getAdjacentAliveVariant(variants, "variant-1", -1)?.variantIndex).toBe(3);
	});
});
