import { clipMarkdown, TASK_CONVERSATION_TEXT_LIMIT } from "../../shared/task-conversation-model";

/**
 * The folded half of a message is Markdown that has to stand on its own. Cutting
 * at a character index is what breaks it, so these are the shapes that break.
 */
describe("clipMarkdown", () => {
	it("never carries more than the budget plus its own marker", () => {
		const text = "x".repeat(TASK_CONVERSATION_TEXT_LIMIT * 3);
		const { text: cut } = clipMarkdown(text);
		expect(cut.length).toBeLessThanOrEqual(TASK_CONVERSATION_TEXT_LIMIT + 4);
	});
});
