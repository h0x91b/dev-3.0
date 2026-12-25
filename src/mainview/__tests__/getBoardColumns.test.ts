import { getBoardColumns, laneAcceptsProject, laneColumnIdForProject } from "../../shared/types";
import type { BoardColumnSlot, CustomColumn, Project } from "../../shared/types";

type ProjectInput = Parameters<typeof getBoardColumns>[0][number];
type BoardOpts = Parameters<typeof getBoardColumns>[1];

/**
 * A board whose subject is ONE project. Every case below asserts through it: a
 * set of one must keep producing exactly what a project board renders today.
 */
const one = (p: ProjectInput, opts?: BoardOpts) => getBoardColumns([p], opts);

function customCol(id: string, name = id): CustomColumn {
	return { id, name, color: "#123456", llmInstruction: `move here for ${name}` };
}

/** Flatten slots to comparable tokens: builtin → status, custom → `custom:<id>`. */
function tokens(slots: BoardColumnSlot[]): string[] {
	return slots.map((s) => (s.type === "builtin" ? s.status : `custom:${s.col.id}`));
}

function project(overrides: Partial<Project> = {}): ProjectInput {
	return { id: "p1", ...overrides } as ProjectInput;
}

describe("getBoardColumns", () => {
	it("default git board (no columnOrder, no custom) — all built-ins in lifecycle order", () => {
		expect(tokens(one(project()))).toEqual([
			"todo",
			"in-progress",
			"user-questions",
			"review-by-ai",
			"review-by-user",
			"review-by-colleague",
			"completed",
			"cancelled",
		]);
	});

	it("AI Review stays visible (even when disabled) if it currently has items", () => {
		const result = tokens(
			one(project({ builtinColumnAgents: {} }), { occupiedStatuses: new Set(["review-by-ai"] as const) }),
		);
		expect(result).toContain("review-by-ai");
	});

	it("an occupied column listed in a stored columnOrder keeps its stored position", () => {
		const result = tokens(
			one(
				project({ peerReviewEnabled: false, columnOrder: ["todo", "review-by-colleague", "completed"] }),
				{ occupiedStatuses: new Set(["review-by-colleague"] as const) },
			),
		);
		expect(result.slice(0, 3)).toEqual(["todo", "review-by-colleague", "completed"]);
	});

	it("skips a columnOrder entry that references a non-existent custom column", () => {
		const result = tokens(one(project({ columnOrder: ["todo", "ghost-column", "in-progress"] })));
		expect(result).not.toContain("custom:ghost-column");
		expect(result).toContain("todo");
		expect(result).toContain("in-progress");
	});
});

// ---- The board's subject is a SET of projects (the unified space board) ----

describe("getBoardColumns across several projects", () => {
	function p(id: string, overrides: Partial<Project> = {}): ProjectInput {
		return { id, ...overrides } as ProjectInput;
	}

	/** Which projects contribute to each custom lane, by lane name. */
	function laneMembers(slots: BoardColumnSlot[]): Record<string, string[]> {
		const out: Record<string, string[]> = {};
		for (const s of slots) if (s.type === "custom") out[s.col.name] = s.members.map((m) => `${m.projectId}:${m.columnId}`);
		return out;
	}

	it("same-named custom columns merge into one lane carrying both projects' column ids", () => {
		const slots = getBoardColumns([
			p("a", { customColumns: [customCol("a-hold", "On hold")] }),
			p("b", { customColumns: [customCol("b-hold", "On hold")] }),
		]);
		expect(tokens(slots).filter((token) => token.startsWith("custom:"))).toEqual(["custom:a-hold"]);
		expect(laneMembers(slots)).toEqual({ "On hold": ["a:a-hold", "b:b-hold"] });
	});

	it("built-in lanes accept a card from any project; a merged lane only from its members", () => {
		const slots = getBoardColumns([
			p("a", { customColumns: [customCol("a-hold", "On hold")] }),
			p("b", { customColumns: [customCol("b-deploy", "Deploy")] }),
		]);
		const todo = slots.find((s) => s.type === "builtin" && s.status === "todo")!;
		const hold = slots.find((s) => s.type === "custom" && s.col.id === "a-hold")!;
		expect(laneAcceptsProject(todo, "b")).toBe(true);
		expect(laneAcceptsProject(hold, "a")).toBe(true);
		expect(laneAcceptsProject(hold, "b")).toBe(false);
	});

	it("a drop writes the custom-column id of the dropped card's OWN project", () => {
		const slots = getBoardColumns([
			p("a", { customColumns: [customCol("a-hold", "On hold")] }),
			p("b", { customColumns: [customCol("b-hold", "On hold")] }),
		]);
		const hold = slots.find((s) => s.type === "custom")!;
		expect(laneColumnIdForProject(hold, "a")).toBe("a-hold");
		expect(laneColumnIdForProject(hold, "b")).toBe("b-hold");
		expect(laneColumnIdForProject(hold, "c")).toBeNull();
	});
});
