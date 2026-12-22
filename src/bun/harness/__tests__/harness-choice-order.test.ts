import { describe, expect, it } from "vitest";
import { inChoiceOrder } from "../choice-order";

const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("inChoiceOrder", () => {
	it("applies one task's edits in arrival order even when an earlier one is slower, chats included", async () => {
		const stored: string[] = [];
		const ids = { projectId: "p", taskId: "t1" };
		const edits = [
			inChoiceOrder(ids, async () => (await later(30), stored.push("low"), "low")),
			inChoiceOrder({ ...ids, taskId: "t1_chat_abc" }, async () => (stored.push("medium"), "medium")),
			inChoiceOrder(ids, async () => (await later(5), stored.push("high"), "high")),
		];
		expect(await Promise.all(edits)).toEqual(["low", "medium", "high"]);
		expect(stored).toEqual(["low", "medium", "high"]);
	});

	it("keeps going after a refused edit, and never holds another task's edits", async () => {
		const order: string[] = [];
		const refused = inChoiceOrder({ projectId: "p", taskId: "t2" }, async () => {
			await later(20);
			order.push("refused");
			throw new Error("signed out");
		});
		const other = inChoiceOrder({ projectId: "p", taskId: "t3" }, async () => void order.push("other task"));
		const next = inChoiceOrder({ projectId: "p", taskId: "t2" }, async () => void order.push("next"));
		await expect(refused).rejects.toThrow("signed out");
		await Promise.all([other, next]);
		expect(order).toEqual(["other task", "refused", "next"]);
	});
});
