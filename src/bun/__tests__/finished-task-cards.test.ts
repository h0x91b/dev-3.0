import { describe, expect, it } from "vitest";
import type { Task } from "../../shared/types";
import { cardsForFinishedTasks, keepLoadedDetails, withFinishedDescriptions } from "../../shared/finished-task-cards";

const task = (id: string, over: Partial<Task> = {}): Task => ({
	id, seq: 1, projectId: "p1", title: id, description: `about ${id}`, status: "completed", updatedAt: "2026-01-01",
	notes: [{ id: "n", content: "x".repeat(1000), source: "ai", createdAt: "", updatedAt: "" }],
	movements: [{ id: "m" }], sharedArtifacts: [{ id: "a" }], customTitle: "Kept", prNumber: 7,
	prStatusCache: { number: 7, url: "u", ciStatus: "success", checks: [{ name: "c" }] },
	...over,
} as unknown as Task);

describe("cardsForFinishedTasks", () => {
	it("sends live tasks whole and finished ones as what a card draws", () => {
		const live = task("live", { status: "in-progress" });
		const [sentLive, card] = cardsForFinishedTasks([live, task("old", { status: "cancelled" })], "card");
		expect(sentLive).toBe(live);
		expect(card).toMatchObject({ id: "old", cardOnly: "bare", description: "", customTitle: "Kept", prNumber: 7, prStatusCache: { ciStatus: "success", checks: [] } });
		for (const field of ["notes", "movements", "sharedArtifacts"]) expect(card).not.toHaveProperty(field);
		expect(cardsForFinishedTasks([task("old")], "card-and-moves")[0]!.movements).toHaveLength(1);
	});

	it("changes nothing for a page that asks for whole tasks", () => {
		const tasks = [task("old")];
		expect(cardsForFinishedTasks(tasks, "whole")).toBe(tasks);
	});
});

describe("keepLoadedDetails", () => {
	const cards = (tasks: Task[]) => cardsForFinishedTasks(tasks, "card");

	it("keeps a loaded task or description through a reload, unless the task changed since", () => {
		const same = task("same");
		const changed = task("changed");
		const [described] = withFinishedDescriptions(cards([task("described")]), "p1", { described: "about described" });
		const next = keepLoadedDetails([same, changed, described!], cards([same, { ...changed, updatedAt: "2026-02-02" }, task("described"), task("new")]));
		expect(next[0]).toBe(same);
		expect(next[1]).toMatchObject({ cardOnly: "bare", updatedAt: "2026-02-02" });
		expect(next[2]).toMatchObject({ cardOnly: "described", description: "about described" });
		expect(next[3]).toMatchObject({ cardOnly: "bare" });
	});

	it("hands the desktop app's list back untouched", () => {
		const incoming = [task("old")];
		expect(keepLoadedDetails([task("old")], incoming)).toBe(incoming);
	});
});

describe("withFinishedDescriptions", () => {
	it("fills only that project's cards and marks them even without a description, so a search asks once", () => {
		const [mine, gone, other] = withFinishedDescriptions(cardsForFinishedTasks([task("mine"), task("gone"), task("other", { projectId: "p2" })], "card"), "p1", { mine: "text" });
		expect(mine).toMatchObject({ description: "text", cardOnly: "described" });
		expect(gone).toMatchObject({ description: "", cardOnly: "described" });
		expect(other).toMatchObject({ cardOnly: "bare" });
	});
});
