import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessQuestion } from "../../../shared/harness-conversation";
import { QuestionCard } from "../../components/HarnessConversationView";
import { I18nProvider } from "../../i18n";
import { AttachmentPreviewHost } from "../AttachmentPreview";
import { _resetPickDrafts } from "../question-answer";

const { readHarnessQuestionPicture } = vi.hoisted(() => ({ readHarnessQuestionPicture: vi.fn() }));
const openRef = vi.hoisted(() => vi.fn());
vi.mock("../../task-ref-open", async (original) => ({ ...(await original<object>()), activateTaskPrRef: openRef }));
vi.mock("../../rpc", () => ({ api: { request: { readHarnessQuestionPicture, previewTaskPrRef: async () => null } }, isElectrobun: false, getRpcConnectionState: () => "connected" }));

const ITEMS = [
	{ question: "Fix the race?", options: ["Fix", "Skip"], recommended: "Fix" },
	{ question: "Which suites?", options: ["Unit", "E2E"], multiple: true as const },
	{ question: "Name it", options: [] },
];
const sheet: HarnessQuestion = { id: "q-sheet", toolCallId: "c1", question: "Three findings", options: [], items: ITEMS };
let pictureId = 0;
/** A new id each time: the picture cache outlives a test. */
const pictures = (): HarnessQuestion => ({ id: `q-pic-${++pictureId}`, toolCallId: "c2", question: "Which look?", options: ["Calm", "Bold"], pictures: 2 });

function show(question: HarnessQuestion, over: Partial<Parameters<typeof QuestionCard>[0]> = {}) {
	const onAnswer = vi.fn(async () => true);
	const onDismiss = vi.fn(async () => true);
	const view = render(
		<I18nProvider>
			<QuestionCard question={question} onAnswer={onAnswer} onDismiss={onDismiss} projectId="p1" taskId="t1" {...over} />
			<AttachmentPreviewHost />
		</I18nProvider>,
	);
	return { onAnswer, onDismiss, user: userEvent.setup(), unmount: view.unmount };
}
const item = (name: RegExp) => within(screen.getByRole("group", { name }));
const send = () => screen.getByRole("button", { name: "Send answers" });

beforeEach(() => {
	// Without it everything counts as near the screen; happy-dom's own never reports anything.
	vi.stubGlobal("IntersectionObserver", undefined);
	_resetPickDrafts();
	openRef.mockReset();
	readHarnessQuestionPicture.mockReset().mockImplementation(async ({ index }: { index: number }) => ({ dataUrl: `data:image/png;base64,${index}` }));
});

afterEach(() => vi.unstubAllGlobals());

describe("decision sheet", () => {
	it("sends every decision at once, and only when each has an answer", async () => {
		const { onAnswer, user } = show(sheet);
		await user.click(item(/Fix the race/).getByRole("radio", { name: "Skip" }));
		await user.click(item(/Which suites/).getByRole("checkbox", { name: "E2E" }));
		await user.click(item(/Which suites/).getByRole("checkbox", { name: "Unit" }));
		expect(screen.getByTestId("harness-sheet-progress")).toHaveTextContent("2 of 3 answered");
		expect(send()).toBeDisabled();
		await user.type(item(/Name it/).getByRole("textbox"), " atlas ");
		await user.click(send());
		expect(onAnswer.mock.calls).toEqual([["q-sheet", { picks: [{ options: [1] }, { options: [0, 1] }, { options: [], text: "atlas" }] }]]);
	});

	it("keeps what was picked while the user looks at another task", async () => {
		const { user, unmount } = show(sheet);
		await user.click(item(/Fix the race/).getByRole("radio", { name: "Skip" }));
		unmount();
		show(sheet);
		expect(item(/Fix the race/).getByRole("radio", { name: "Skip" })).toBeChecked();
	});

	it("keeps the picks and says why when the answers did not go", async () => {
		const onAnswer = vi.fn(async () => {
			throw new Error("disk full");
		});
		const { user } = show({ ...sheet, items: ITEMS.slice(0, 1) }, { onAnswer });
		await user.click(screen.getByRole("radio", { name: "Skip" }));
		await user.click(send());
		expect(await screen.findByRole("alert")).toHaveTextContent("disk full");
		expect(screen.getByRole("radio", { name: "Skip" })).toBeChecked();
	});
});

describe("picture question", () => {
	it("shows a picture per option and sends the picked one by index, with the remark", async () => {
		const question = pictures();
		const { onAnswer, user } = show(question);
		expect((await screen.findAllByTestId("harness-picture")).map((image) => image.getAttribute("alt"))).toEqual(["Calm", "Bold"]);
		await user.click(screen.getByRole("radio", { name: /Bold/ }));
		expect(onAnswer).not.toHaveBeenCalled();
		await user.type(screen.getByRole("textbox"), "larger type");
		await user.click(screen.getByRole("button", { name: "Choose Bold" }));
		expect(onAnswer.mock.calls).toEqual([[question.id, { option: 1, text: "larger type" }]]);
	});
});

describe("references in a question", () => {
	const REF_ITEMS = [{ question: "<seq:3304> needs a review?", options: ["Merge <pr:2925>", "Wait for <seq:a1c9fe4e/12>"], recommended: "Merge <pr:2925>" }];
	const refSheet: HarnessQuestion = { id: "q-refs", toolCallId: "c9", question: "Two things", options: [], items: REF_ITEMS };

	it("still picks such an option from its label, and sends it", async () => {
		const { onAnswer, user } = show(refSheet);
		const option = screen.getByRole<HTMLInputElement>("radio", { name: "Wait for seq:a1c9fe4e/12" });
		await user.click(option.labels![0]);
		expect(option).toBeChecked();
		await user.click(send());
		expect(onAnswer.mock.calls).toEqual([["q-refs", { picks: [{ options: [1] }] }]]);
		expect(openRef).not.toHaveBeenCalled();
	});
});

