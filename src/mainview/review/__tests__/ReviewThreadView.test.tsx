import { fireEvent, render, screen } from "@testing-library/react";
import type { ReviewComment } from "../../../shared/review";
import { I18nProvider } from "../../i18n";
import { ReviewThreadView } from "../ReviewThreadView";

const LINE_PX = 20;

const comment: ReviewComment = {
	id: "c1",
	body: "Why this line?",
	createdAt: "2026-12-31T09:00:00.000Z",
	sentAt: "2026-12-31T09:01:00.000Z",
	replies: [{ id: "r1", author: "agent", body: "It is needed.", createdAt: "2026-12-31T09:02:00.000Z" }],
	anchor: { kind: "diff-line", fileId: "a.ts", filePath: "a.ts", side: "newFile", startLine: 1, endLine: 1 },
};

describe("ReviewThreadView reply field", () => {
	afterEach(() => vi.restoreAllMocks());

	it("fits its height to the draft, stops at the limit and shrinks back", () => {
		vi.spyOn(HTMLTextAreaElement.prototype, "scrollHeight", "get").mockImplementation(function (this: HTMLTextAreaElement) {
			return Math.max(this.value.split("\n").length * LINE_PX, Number.parseInt(this.style.height, 10) || 0);
		});
		render(
			<I18nProvider>
				<ReviewThreadView
					comments={[comment]}
					label="New line 1"
					registerCommentRef={() => {}}
					editingCommentId={null}
					onStartEdit={() => {}}
					onCancelEdit={() => {}}
					onSaveEdit={() => undefined}
					onDeleteComment={() => {}}
					onSendComment={() => {}}
					onReplyComment={async () => true}
					sendingCommentIds={{}}
				/>
			</I18nProvider>,
		);
		const field = screen.getByRole("textbox");
		const heightOf = (draft: string) => {
			fireEvent.change(field, { target: { value: draft } });
			return field.style.height;
		};

		expect(heightOf("one")).toBe("20px");
		expect(heightOf("one\ntwo\nthree")).toBe("60px");
		expect(heightOf(Array(40).fill("long").join("\n"))).toBe("200px");
		expect(heightOf("one")).toBe("20px");
	});
});
