import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessQuestion, HarnessSettledQuestion } from "../../../shared/harness-conversation";
import { QuestionCard, QuestionRecord } from "../../components/HarnessConversationView";
import { I18nProvider } from "../../i18n";
import { AttachmentPreviewHost } from "../AttachmentPreview";
import { DecisionDock, questionDecision } from "../DecisionDock";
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
	it("marks the recommendation without picking it", () => {
		show(sheet);
		expect(item(/Fix the race/).getByRole("radio", { name: /Fix.*recommended/ })).not.toBeChecked();
	});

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

	it("lets a pick go again, and takes own words instead of an option", async () => {
		const { user } = show(sheet);
		const first = item(/Fix the race/);
		await user.click(first.getByRole("radio", { name: "Skip" }));
		await user.click(first.getByRole("radio", { name: "Skip" }));
		expect(first.getByRole("radio", { name: "Skip" })).not.toBeChecked();
		await user.click(first.getByRole("button", { name: "Own words…" }));
		expect(first.getByRole("textbox")).toHaveFocus();
		await user.keyboard("later");
		expect(screen.getByTestId("harness-sheet-progress")).toHaveTextContent("1 of 3 answered");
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

	it("closes the whole sheet with Dismiss", async () => {
		const { onAnswer, onDismiss, user } = show(sheet);
		await user.click(screen.getByRole("button", { name: "Dismiss" }));
		expect(onDismiss).toHaveBeenCalledWith("q-sheet");
		expect(onAnswer).not.toHaveBeenCalled();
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

	it("takes words alone when none of the pictures fits", async () => {
		const question = pictures();
		const { onAnswer, user } = show(question);
		await user.type(screen.getByRole("textbox"), "neither{Enter}");
		expect(onAnswer).toHaveBeenCalledWith(question.id, { text: "neither" });
	});

	it("opens a picture from the picture itself or its magnifier without touching the choice or the remark", async () => {
		const { onAnswer, user } = show(pictures());
		await user.click(screen.getByRole("radio", { name: "Bold" }));
		await user.type(screen.getByRole("textbox"), "larger type");
		for (const open of (await screen.findAllByRole("button", { name: "Open Calm full size" }))) {
			await user.click(open);
			await user.click(await screen.findByRole("button", { name: "Next attachment" }));
			await user.keyboard("{Escape}");
			await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
			expect(screen.getByRole("radio", { name: "Bold" })).toBeChecked();
			expect(screen.getByRole("textbox")).toHaveValue("larger type");
		}
		expect(onAnswer).not.toHaveBeenCalled();
	});

	it("picks by the caption too", async () => {
		const { user } = show(pictures());
		await user.click(screen.getByText("Calm"));
		expect(screen.getByRole("radio", { name: "Calm" })).toBeChecked();
	});

	it("says when a picture is gone and still lets the user answer", async () => {
		readHarnessQuestionPicture.mockResolvedValue({ dataUrl: null });
		show(pictures());
		expect(await screen.findAllByText("This picture is gone.")).toHaveLength(2);
		expect(screen.getByRole("radio", { name: /Calm/ })).toBeEnabled();
	});

	it("says when dev3 removed a picture, in the question and in its record", async () => {
		readHarnessQuestionPicture.mockResolvedValue({ dataUrl: null, removed: true });
		const question = pictures();
		show(question);
		expect(await screen.findAllByText("This image was removed to free disk space a month after the task was closed.")).toHaveLength(2);
		render(<I18nProvider><QuestionRecord question={question} settled={{ outcome: "answered", at: null, options: question.options, pictures: 2, picks: [{ options: [0] }] }} projectId="p1" taskId="t1" /></I18nProvider>);
		expect(await screen.findAllByText("Removed to free space")).toHaveLength(2);
	});
});

describe("their record in the conversation", () => {
	const record = (question: HarnessQuestion, settled: Partial<HarnessSettledQuestion>) =>
		render(
			<I18nProvider>
				<QuestionRecord question={question} settled={{ outcome: "answered", at: null, ...settled }} projectId="p1" taskId="t1" />
			</I18nProvider>,
		);

	it("shows each decision with what was picked, not the text the agent read", () => {
		record(sheet, { answer: "1. Fix the race? → …", items: ITEMS, picks: [{ options: [1], text: "later" }, { options: [0, 1] }, { options: [], text: "atlas" }] });
		expect(screen.getAllByTestId("harness-sheet-picked").map((each) => each.textContent)).toEqual(["Skip · later", "Unit, E2E", "atlas"]);
		expect(screen.queryByText(/→/)).toBeNull();
	});

	it("shows a dismissed sheet's decisions with nothing picked", () => {
		record(sheet, { outcome: "dismissed", items: ITEMS });
		expect(screen.getByText("Fix the race?")).toBeInTheDocument();
		expect(screen.queryByTestId("harness-sheet-picked")).toBeNull();
	});

	it("keeps the pictures, marks the chosen one and shows the remark", async () => {
		record(pictures(), { answer: "Bold (b.png)", options: ["Calm", "Bold"], pictures: 2, picks: [{ options: [1], text: "larger type" }] });
		expect(screen.getByTestId("harness-picture-chosen")).toHaveTextContent("Bold");
		expect(screen.getByTestId("harness-picture-said")).toHaveTextContent("larger type");
		await waitFor(() => expect(screen.getAllByTestId("harness-picture")).toHaveLength(2));
	});
});

describe("references in a question", () => {
	const REF_ITEMS = [{ question: "<seq:3304> needs a review?", options: ["Merge <pr:2925>", "Wait for <seq:a1c9fe4e/12>"], recommended: "Merge <pr:2925>" }];
	const refSheet: HarnessQuestion = { id: "q-refs", toolCallId: "c9", question: "Two things", options: [], items: REF_ITEMS };
	const chip = (name: RegExp) => screen.getByRole("button", { name });
	/** A control inside a control: the browser and a screen reader each make their own sense of it. */
	const nested = () => document.querySelectorAll(":is(button, a, label) :is(button, a), [role=tab] button");
	const opened = () => openRef.mock.calls.map(([uri, options]) => [uri, options.contextProjectId]);

	it("draws them as chips in a sheet, and opens one without choosing its option, by mouse and keyboard", async () => {
		const { user } = show(refSheet);
		expect(document.body.textContent).not.toContain("<seq:");
		expect(document.body.textContent).not.toContain("<pr:");
		expect(nested()).toHaveLength(0);
		await user.click(chip(/<seq:3304>/));
		await user.click(chip(/<pr:2925>/));
		const option = screen.getByRole("radio", { name: "Merge pr:2925 recommended" });
		option.focus();
		await user.tab();
		expect(chip(/<pr:2925>/)).toHaveFocus();
		await user.keyboard("{Enter}");
		await user.keyboard(" ");
		expect(opened()).toEqual([["seq:3304", "p1"], ["pr:2925", "p1"], ["pr:2925", "p1"], ["pr:2925", "p1"]]);
		for (const radio of screen.getAllByRole("radio")) expect(radio).not.toBeChecked();
	});

	it("still picks such an option from its label, and sends it", async () => {
		const { onAnswer, user } = show(refSheet);
		const option = screen.getByRole<HTMLInputElement>("radio", { name: "Wait for seq:a1c9fe4e/12" });
		await user.click(option.labels![0]);
		expect(option).toBeChecked();
		await user.click(send());
		expect(onAnswer.mock.calls).toEqual([["q-refs", { picks: [{ options: [1] }] }]]);
		expect(openRef).not.toHaveBeenCalled();
	});

	it("keeps a one-click option and its chip apart", async () => {
		const { onAnswer, user } = show({ id: "q-plain", toolCallId: "c8", question: "Which?", options: ["Ship <seq:7>", "<b>No</b>"] });
		expect(nested()).toHaveLength(0);
		await user.click(chip(/<seq:7>/));
		expect(onAnswer).not.toHaveBeenCalled();
		// Anything else in the text stays text.
		expect(screen.getByRole("button", { name: "<b>No</b>" })).toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Ship seq:7" }));
		expect(onAnswer.mock.calls).toEqual([["q-plain", { option: 0 }]]);
	});

	it("does the same for pictures and for their record", async () => {
		const question = { ...pictures(), options: ["As in <pr:5>", "Bold"] };
		const { user, unmount } = show(question);
		await user.click(chip(/<pr:5>/));
		expect(screen.getByRole("radio", { name: "As in pr:5" })).not.toBeChecked();
		expect(nested()).toHaveLength(0);
		unmount();
		render(<I18nProvider><QuestionRecord question={question} settled={{ outcome: "answered", at: null, options: question.options, pictures: 2, picks: [{ options: [0], text: "see <seq:8>" }] }} projectId="p1" taskId="t1" /><AttachmentPreviewHost /></I18nProvider>);
		expect(nested()).toHaveLength(0);
		await user.click(chip(/<pr:5>/));
		await user.click(chip(/<seq:8>/));
		expect(screen.queryByRole("dialog", { name: "As in pr:5" })).toBeNull();
		expect(opened().map(([uri]) => uri)).toEqual(["pr:5", "pr:5", "seq:8"]);
		await user.click(screen.getByTestId("harness-picture-chosen"));
		expect(await screen.findByRole("dialog", { name: "As in pr:5" })).toBeInTheDocument();
	});

	it("keeps them in the answered, the plain and the withdrawn record", () => {
		const card = (question: HarnessQuestion, settled: Partial<HarnessSettledQuestion>) => <QuestionRecord question={question} settled={{ outcome: "answered", at: null, ...settled }} projectId="p1" taskId="t1" />;
		const { container } = render(
			<I18nProvider>
				{card(refSheet, { items: REF_ITEMS, picks: [{ options: [0], text: "then <seq:21>" }] })}
				{card({ ...refSheet, items: undefined, options: ["Take <seq:22>"] }, { answer: "or <seq:23>" })}
				{card({ ...refSheet, items: undefined }, { outcome: "withdrawn", reason: "done in <pr:24>" })}
			</I18nProvider>,
		);
		expect(container.textContent).not.toMatch(/<(seq|pr):/);
		expect([...container.querySelectorAll("[data-task-ref]")].map((each) => each.getAttribute("data-task-ref"))).toEqual(["seq:3304", "pr:2925", "seq:21", "seq:22", "seq:23", "pr:24"]);
	});
});

describe("the dock", () => {
	it("gives a tall decision more room than a plain one", () => {
		const dock = (tall: boolean) => {
			const { unmount } = render(
				<I18nProvider>
					<DecisionDock taskId="t1" decisions={[{ key: questionDecision("q"), label: "Q", card: <p>card</p>, tall }]} onEmpty={() => {}} />
				</I18nProvider>,
			);
			const { className } = screen.getByTestId("harness-decision-dock");
			unmount();
			return className;
		};
		expect(dock(true)).toContain("max-h-[65%]");
		expect(dock(false)).toContain("max-h-[33%]");
	});
});
