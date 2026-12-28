import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Context } from "cordis";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEV3_AGENT_ID } from "../../../shared/dev3-agent";
import type { HarnessConversation, HarnessQuestion, HarnessQuestions } from "../../../shared/harness-conversation";
import type { HarnessDiscussion } from "../../../shared/harness-discussions";
import type { Project, Task } from "../../../shared/types";
import { decisionCount, resetDecisionCounts, setTopicsChat, topicCount, unreadAnswerTopics } from "../../harness/decision-count";
import { _resetDiscussionStore, keepReplyDraft, markDiscussionSeen, replyDraftOf } from "../../harness/discussion-store";
import { _resetTopicStore, openTopic, setCoordinatorQuestions } from "../../harness/topic-store";
import { PictureQuestionCard } from "../../harness/PictureQuestion";
import { _resetPickDrafts, answerKey, answerWords } from "../../harness/question-answer";
import { coordinatorTopics, waitingTopicCount } from "../../harness/topics";
import { HARNESS_EVENT } from "../../harness/useHarnessConversation";
import { I18nProvider } from "../../i18n";
import { AnswerLostError } from "../../rpc-answer-lost";
import { toast } from "../../toast";
import { TopicsPanel } from "../topics-panel";

const request = vi.hoisted(() => new Proxy({} as Record<string, ReturnType<typeof vi.fn>>, { get: (made, name: string) => (made[name] ??= vi.fn(async () => undefined)) }));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false, getRpcConnectionState: () => "connected" }));
vi.mock("../../toast", () => ({ toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() } }));

const at = (minute: number) => `2026-12-24T10:${String(minute).padStart(2, "0")}:00.000Z`;
const TASK = { id: "t1", projectId: "p1", seq: 1, agentId: DEV3_AGENT_ID, taskType: "coordinator", title: "Coordinator" } as Task;
const OTHER = { id: "t2", projectId: "p1", seq: 116, title: "Dev#116 Keep the right panel" } as Task;
const PROJECT = { id: "p1" } as Project;

const thread = (over: Partial<HarnessDiscussion> = {}): HarnessDiscussion => ({ id: "d-1", startedBy: "chat", turn: "user", at: at(1), messages: [{ id: "m1", at: at(1), from: "user", text: "What about our PRs?" }, { id: "m2", at: at(2), from: "agent", text: "None merged yet" }], ...over });
const question = (over: Partial<HarnessQuestion> = {}): HarnessQuestion => ({ id: "q1", toolCallId: "c1", question: "Open the PR?", options: ["Open it", "Not yet"], topicId: "d-1", at: at(3), ...over });

/** A topic the user closed. */
const done = (over: Partial<HarnessDiscussion> = {}) => thread({ turn: "none", resolvedAt: at(5), turnAt: at(5), ...over });
const page = (topics: HarnessDiscussion[], next: { at: string; id: string } | null = null) => ({ topics, settled: [], next });

const conversation = (discussions: HarnessDiscussion[], questions: HarnessQuestions = { open: [], settled: [] }, finishedTopics?: number) =>
	({ messages: [], truncated: false, sessionId: "s1", runningRunId: null, runningMessage: null, runStarts: {}, runStats: {}, interrupted: false, newerVersion: false, queued: 0, queue: { items: [], together: true, held: false, waitsFor: null }, questions, approval: null, extensionFailure: null, unsentTurn: null, composer: {}, discussions, finishedTopics }) as unknown as HarnessConversation;

function panel(task: Task = TASK) {
	return (
		<I18nProvider>
			<TopicsPanel ctx={{} as Context} taskId="t1" task={task} project={PROJECT} tasks={[TASK, OTHER]} presentation="docked" close={() => {}} />
		</I18nProvider>
	);
}

async function show(discussions: HarnessDiscussion[], questions?: HarnessQuestions, finishedTopics?: number) {
	request.getHarnessConversation.mockResolvedValue(conversation(discussions, questions, finishedTopics));
	const view = render(panel());
	await screen.findByTestId("topic-list");
	await waitFor(() => expect(screen.queryAllByTestId(/^topic-(card|empty)$/)).not.toHaveLength(0));
	return view;
}

const card = (id: string) => screen.getAllByTestId("topic-card").find((each) => each.dataset.topic === id)!;
const shownCards = () => screen.queryAllByTestId("topic-card").map((each) => each.dataset.topic);
const emit = (event: object) => act(() => void window.dispatchEvent(new CustomEvent(HARNESS_EVENT, { detail: { projectId: "p1", taskId: "t1", runId: "", ...event } })));
const push = (discussions: HarnessDiscussion[], finishedTopics?: number) => emit({ kind: "discussions", discussions, finishedTopics });

beforeEach(() => {
	for (const name of ["answerHarnessQuestion", "dismissHarnessQuestion", "replyHarnessDiscussion", "resolveHarnessDiscussion", "getHarnessConversation", "readFinishedHarnessTopics"]) request[name].mockReset();
	request.readFinishedHarnessTopics.mockResolvedValue(page([]));
	request.listExtensions.mockResolvedValue({ enabled: false, extensions: [] });
	request.answerHarnessQuestion.mockResolvedValue({ answered: true });
	request.dismissHarnessQuestion.mockResolvedValue({ dismissed: true });
	request.replyHarnessDiscussion.mockResolvedValue({ ok: true });
	request.resolveHarnessDiscussion.mockResolvedValue({ ok: true });
	localStorage.clear();
	_resetDiscussionStore();
	_resetTopicStore();
	_resetPickDrafts();
	answerWords.clear();
	setCoordinatorQuestions("topics");
	resetDecisionCounts();
	vi.mocked(toast.success).mockClear();
	vi.mocked(toast.error).mockClear();
	return () => vi.restoreAllMocks();
});

describe("what was read", () => {
	it("keeps an unread finished answer out of For you, list and count, and marks the Archive", async () => {
		const news = thread({ turn: "none", turnAt: at(2) });
		expect(waitingTopicCount(conversation([news]))).toBe(0);
		await show([news]);
		expect(shownCards()).toEqual([]);
		expect(screen.getByTestId("topic-filter-user")).toHaveTextContent("For you0");
		expect(screen.getByTestId("topic-unread-dot")).toBeInTheDocument();
		// Read in another window.
		push([{ ...news, readTo: at(2) }]);
		expect(screen.queryByTestId("topic-unread-dot")).toBeNull();
	});

	it("tells the host once how far a thread was read", () => {
		request.readHarnessDiscussion.mockClear();
		markDiscussionSeen("p1", "t1", thread());
		markDiscussionSeen("p1", "t1", thread());
		expect(request.readHarnessDiscussion).toHaveBeenCalledExactlyOnceWith({ projectId: "p1", taskId: "t1", discussionId: "d-1", to: at(2), merges: 0 });
	});
});

describe("who gets the Topics tab", () => {
	it("is a coordinator's own primary dev3 chat only", () => {
		expect(coordinatorTopics(TASK, "t1")).toBe(true);
		expect(coordinatorTopics(TASK, "t1_chat_extra")).toBe(false);
		expect(coordinatorTopics({ ...TASK, taskType: null }, "t1")).toBe(false);
		expect(coordinatorTopics({ ...TASK, foreignCode: true }, "t1")).toBe(false);
	});

	it("has the tab and its count only while the setting has topics on", () => {
		const waiting = conversation([thread()]);
		setCoordinatorQuestions("chat");
		expect([coordinatorTopics(TASK, "t1"), waitingTopicCount(waiting)]).toEqual([false, 0]);
		setCoordinatorQuestions("topics");
		expect([coordinatorTopics(TASK, "t1"), waitingTopicCount(waiting)]).toEqual([true, 1]);
	});
});

describe("replying to a question", () => {
	it("answers with the picked option and the user's words", async () => {
		const user = userEvent.setup();
		await show([thread()], { open: [question()], settled: [] });
		await user.click(screen.getByRole("radio", { name: /Open it/ }));
		await user.type(screen.getByTestId("topic-field"), "as a draft{Enter}");
		await waitFor(() => expect(request.answerHarnessQuestion).toHaveBeenCalledWith({ projectId: "p1", taskId: "t1", questionId: "q1", option: 0, text: "as a draft", sendId: expect.any(String), draft: expect.anything() }));
		expect(request.replyHarnessDiscussion).not.toHaveBeenCalled();
		await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Answer sent: Open it. as a draft", expect.anything()));
	});

	it("writes in the topic and leaves the question open when no option is picked", async () => {
		const user = userEvent.setup();
		await show([thread()], { open: [question()], settled: [] });
		await user.type(screen.getByTestId("topic-field"), "Why now?{Enter}");
		await waitFor(() => expect(request.replyHarnessDiscussion).toHaveBeenCalledWith({ projectId: "p1", taskId: "t1", discussionId: "d-1", text: "Why now?", messageId: expect.any(String), sendId: expect.any(String), draft: expect.anything() }));
		expect(request.answerHarnessQuestion).not.toHaveBeenCalled();
		expect(toast.success).not.toHaveBeenCalled();
		await waitFor(() => expect(shownCards()).toEqual([]));
		await user.click(screen.getByTestId("topic-filter-agent"));
		expect(screen.getAllByRole("radio")).toHaveLength(2);
	});

	it("takes the words alone as the answer of a question with options that has no thread for them", async () => {
		const user = userEvent.setup();
		await show([], { open: [question({ topicId: undefined })], settled: [] });
		await user.type(screen.getByTestId("topic-field"), "Neither, drop it{Enter}");
		await waitFor(() => expect(request.answerHarnessQuestion).toHaveBeenCalledWith({ projectId: "p1", taskId: "t1", questionId: "q1", text: "Neither, drop it", sendId: expect.any(String), draft: expect.anything() }));
	});

	it("keeps a topic that waits on a watched event where For you counts it", async () => {
		const user = userEvent.setup();
		const linked = thread({ action: { reason: "A review is asked", where: "GitHub", todo: "Approve it", linked: true } });
		await show([linked]);
		await user.type(screen.getByTestId("topic-field"), "On it{Enter}");
		await waitFor(() => expect(screen.getByTestId("topic-field")).toHaveValue(""));
		expect(shownCards()).toEqual(["d-1"]);
		expect(screen.getByTestId("topic-filter-user")).toHaveTextContent("For you1");
		expect(screen.getByTestId("topic-filter-agent")).toHaveTextContent("In progress0");
	});

	it("takes the words as the answer of a question without options", async () => {
		const user = userEvent.setup();
		await show([thread()], { open: [question({ options: [] })], settled: [] });
		await user.type(screen.getByTestId("topic-field"), "Tomorrow{Enter}");
		await waitFor(() => expect(request.answerHarnessQuestion).toHaveBeenCalledWith({ projectId: "p1", taskId: "t1", questionId: "q1", text: "Tomorrow", sendId: expect.any(String), draft: expect.anything() }));
	});

	it("keeps no words to send twice when the connection lost the answer's reply", async () => {
		const user = userEvent.setup();
		await show([thread()], { open: [question({ options: [] })], settled: [] });
		request.answerHarnessQuestion.mockRejectedValueOnce(new AnswerLostError("RPC connection closed"));
		request.getHarnessDelivery.mockResolvedValueOnce({ status: "delivered", answer: { answered: true } });
		await user.type(screen.getByTestId("topic-field"), "Tomorrow{Enter}");
		await waitFor(() => expect(replyDraftOf("t1", "d-1")?.text ?? "").toBe(""));
		await waitFor(() => expect(toast.success).toHaveBeenCalled());
		expect(request.answerHarnessQuestion).toHaveBeenCalledTimes(1);
		expect(request.replyHarnessDiscussion).not.toHaveBeenCalled();
	});

	it("labels an answer recorded from chat and opens the message it came from", async () => {
		const user = userEvent.setup();
		const other = thread({ id: "d-2", at: at(4) });
		const recorded = { toolCallId: "c1", outcome: "answered" as const, answer: "Yes", question: "Open the PR?", at: at(3), fromChat: true as const };
		// The second one's source is a topic nothing here holds any more.
		await show([thread(), other], { open: [], settled: [{ ...recorded, id: "q1", topicId: "d-1", sourceTopicId: "d-2" }, { ...recorded, id: "q2", topicId: "d-2", sourceTopicId: "gone" }] });
		expect(within(card("d-2")).queryByTestId("question-source")).toBeNull();
		expect(within(card("d-1")).getByTestId("question-recorded")).toBeInTheDocument();
		await user.click(within(card("d-1")).getByTestId("question-source"));
		await waitFor(() => expect(within(card("d-2")).getByTestId("topic-field")).toHaveFocus());
	});

	const several = (): HarnessQuestions => ({ open: [question(), question({ id: "q2", toolCallId: "c2", options: ["Write them", "Later"] }), question({ id: "q3", toolCallId: "c3", options: ["Ship it", "Hold"] })], settled: [] });
	const radio = (name: RegExp) => screen.getByRole("radio", { name });
	const answered = () => request.answerHarnessQuestion.mock.calls.map(([params]) => [params.questionId, params.option, params.text]);

	it("answers every picked question with one press and sends the shared words as a message of the topic", async () => {
		const user = userEvent.setup();
		await show([thread()], several());
		await user.click(radio(/Write them/));
		await user.click(radio(/Open it/));
		await user.type(screen.getByTestId("topic-field"), "Both by Friday{Enter}");
		await waitFor(() => expect(shownCards()).toEqual([]));
		expect(answered()).toEqual([["q1", 0, undefined], ["q2", 0, undefined]]);
		expect(request.replyHarnessDiscussion).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ discussionId: "d-1", text: "Both by Friday" }));
		expect(toast.success).toHaveBeenCalledTimes(1);
		await user.click(screen.getByTestId("topic-filter-agent"));
		expect(radio(/Ship it/)).not.toBeChecked();
	});

	it("ties the words to no question when only one of several is picked", async () => {
		const user = userEvent.setup();
		await show([thread()], several());
		await user.click(radio(/Write them/));
		await user.type(screen.getByTestId("topic-field"), "Why both?{Enter}");
		await waitFor(() => expect(shownCards()).toEqual([]));
		expect(answered()).toEqual([["q2", 0, undefined]]);
		expect(request.replyHarnessDiscussion).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: "Why both?" }));
	});

	it("sends the comment before the answers, and after a failed answer sends again only that one, without it", async () => {
		const user = userEvent.setup();
		await show([thread()], several());
		request.replyHarnessDiscussion.mockRejectedValueOnce(new Error("full"));
		request.answerHarnessQuestion.mockResolvedValueOnce({ answered: true }).mockRejectedValueOnce(new Error("refused"));
		await user.click(radio(/Open it/));
		await user.click(radio(/Write them/));
		await user.type(screen.getByTestId("topic-field"), "Soon{Enter}");
		await screen.findByRole("alert");
		// A refused comment lets no answer go.
		expect(answered()).toEqual([]);
		expect(screen.getByTestId("topic-field")).toHaveValue("Soon");
		await user.click(screen.getByTestId("topic-send"));
		await waitFor(() => expect(answered()).toHaveLength(2));
		await screen.findByRole("alert");
		// The comment moved the card, so the failure is said outside it too; the refused comment moved nothing.
		expect(toast.error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("refused"), { taskId: "t1" });
		expect(request.replyHarnessDiscussion.mock.invocationCallOrder[1]).toBeLessThan(request.answerHarnessQuestion.mock.invocationCallOrder[0]);
		expect(radio(/Open it/)).not.toBeChecked();
		expect(radio(/Write them/)).toBeChecked();
		expect(screen.getByTestId("topic-field")).toHaveValue("");
		await user.click(screen.getByTestId("topic-send"));
		await waitFor(() => expect(answered()).toHaveLength(3));
		expect(answered()[2]).toEqual(["q2", 0, undefined]);
		expect(request.replyHarnessDiscussion).toHaveBeenCalledTimes(2);
	});

	it("keeps words another window wrote for the topic while an answer was on its way", async () => {
		const user = userEvent.setup();
		await show([thread()], { open: [question()], settled: [] });
		let answer = (_: { answered: boolean }) => {};
		request.answerHarnessQuestion.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
		await user.click(radio(/Open it/));
		await user.click(screen.getByTestId("topic-send"));
		await waitFor(() => expect(answered()).toHaveLength(1));
		act(() => keepReplyDraft("t1", "d-1", "One more thing"));
		await act(async () => answer({ answered: true }));
		await waitFor(() => expect(toast.success).toHaveBeenCalled());
		expect(replyDraftOf("t1", "d-1")?.text).toBe("One more thing");
	});

	it("keeps a topic with an open action where it is when its question is answered", async () => {
		const user = userEvent.setup();
		await show([thread({ action: { reason: "A sign-in waits", where: "Its terminal", todo: "Sign in" } })], { open: [question()], settled: [] });
		await user.click(radio(/Open it/));
		await user.click(screen.getByTestId("topic-send"));
		await waitFor(() => expect(radio(/Open it/)).not.toBeChecked());
		expect(shownCards()).toEqual(["d-1"]);
		expect(screen.getByTestId("topic-filter-user")).toHaveTextContent("For you1");
	});

	const sheet = () => question({ id: "s1", toolCallId: "c4", question: "Two findings", options: [], items: [{ question: "Which suites?", options: ["Unit", "E2E"], multiple: true }, { question: "Name it", options: [] }] });
	const box = (name: string) => screen.getByRole("checkbox", { name });

	it("sends a question, a finished sheet and the shared comment with one press", async () => {
		const user = userEvent.setup();
		await show([thread()], { open: [question(), sheet()], settled: [] });
		await user.click(radio(/Open it/));
		await user.click(box("E2E"));
		await user.click(box("Unit"));
		await user.type(screen.getByTestId("topic-sheet-words"), " atlas ");
		await user.type(screen.getByTestId("topic-field"), "Only on staging{Enter}");
		await waitFor(() => expect(request.answerHarnessQuestion).toHaveBeenCalledTimes(2));
		expect(request.replyHarnessDiscussion).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ discussionId: "d-1", text: "Only on staging" }));
		expect(request.replyHarnessDiscussion.mock.invocationCallOrder[0]).toBeLessThan(request.answerHarnessQuestion.mock.invocationCallOrder[0]);
		const ids = { projectId: "p1", taskId: "t1", sendId: expect.any(String), draft: expect.anything() };
		expect(request.answerHarnessQuestion.mock.calls.map(([params]) => params)).toEqual([
			{ ...ids, questionId: "q1", option: 0 },
			{ ...ids, questionId: "s1", picks: [{ options: [0, 1] }, { options: [], text: "atlas" }] },
		]);
	});

	it("sends the words typed beside a chosen picture with it", async () => {
		const user = userEvent.setup();
		const pictures = question({ pictures: 2 });
		// A remark left on the card above the composer waits in the draft both share.
		const chat = render(
			<I18nProvider>
				<PictureQuestionCard question={pictures} onAnswer={async () => true} projectId="p1" taskId="t1" />
			</I18nProvider>,
		);
		await user.type(screen.getByTestId("harness-picture-remark"), "Larger type");
		chat.unmount();
		await show([thread()], { open: [pictures], settled: [] });
		expect(screen.getByTestId("topic-picture-remark")).toHaveValue("Larger type");
		await user.click(radio(/Open it/));
		await user.type(screen.getByTestId("topic-field"), "Only on staging{Enter}");
		await waitFor(() => expect(answered()).toEqual([["q1", 0, "Larger type\n\nOnly on staging"]]));
	});

	it("shows the words left for a question above the composer, and sends them as edited with its pick only", async () => {
		const user = userEvent.setup();
		const [draft, other] = [answerKey("t1", "q1"), answerKey("t1", "q2")];
		answerWords.set(draft, { text: "As a draft" });
		answerWords.set(other, { text: "Half a th" });
		await show([thread()], several());
		const [words] = screen.getAllByTestId("topic-question-words");
		expect(words).toHaveValue("As a draft");
		await user.type(words, ", today");
		await user.click(radio(/Open it/));
		await user.click(screen.getByTestId("topic-send"));
		await waitFor(() => expect(answered()).toEqual([["q1", 0, "As a draft, today"]]));
		await waitFor(() => expect(answerWords.get(draft)).toBeUndefined());
		// A half-typed draft of another question is no answer to it.
		expect(answerWords.get(other)?.text).toBe("Half a th");
	});

	it("keeps an unfinished sheet, with its picks and count, while the other answer goes", async () => {
		const user = userEvent.setup();
		await show([thread()], { open: [question(), sheet()], settled: [] });
		await user.click(box("E2E"));
		// An unfinished sheet alone is nothing to send.
		expect(screen.getByTestId("topic-send")).toBeDisabled();
		await user.click(radio(/Open it/));
		await user.click(screen.getByTestId("topic-send"));
		await waitFor(() => expect(radio(/Open it/)).not.toBeChecked());
		expect(answered().map(([id]) => id)).toEqual(["q1"]);
		expect(box("E2E")).toBeChecked();
		expect(screen.getByTestId("topic-sheet-progress")).toHaveTextContent("1 of 2");
	});

	it("puts the caret in the reply field after a click on the only question's option, and leaves an arrow key on the radios", async () => {
		const user = userEvent.setup();
		const frame = () => act(() => new Promise<void>((done) => requestAnimationFrame(() => done())));
		const { unmount } = await show([thread()], { open: [question()], settled: [] });
		await user.click(radio(/Open it/));
		await waitFor(() => expect(screen.getByTestId("topic-field")).toHaveFocus());
		act(() => radio(/Open it/).focus());
		await user.keyboard("{ArrowDown}");
		await frame();
		expect(radio(/Not yet/)).toHaveFocus();
		unmount();
		// With a second question to answer, Enter in the field would send the first alone.
		await show([thread()], several());
		await user.click(radio(/Write them/));
		await frame();
		expect(radio(/Write them/)).toHaveFocus();
	});

	it("closes a waiting question only after a second click", async () => {
		const user = userEvent.setup();
		await show([thread()], { open: [question()], settled: [] });
		await user.click(screen.getByTestId("topic-close"));
		expect(request.dismissHarnessQuestion).not.toHaveBeenCalled();
		await user.click(screen.getByTestId("topic-dismiss"));
		await waitFor(() => expect(request.resolveHarnessDiscussion).toHaveBeenCalledWith({ projectId: "p1", taskId: "t1", discussionId: "d-1", resolved: true }));
		expect(request.dismissHarnessQuestion).toHaveBeenCalledWith({ projectId: "p1", taskId: "t1", questionId: "q1" });
	});
});

describe("the list", () => {
	it("keeps the agent's newest words in sight, however many questions were settled after them", async () => {
		const settled = [2, 3, 4, 5].map((minute) => ({ id: `q${minute}`, toolCallId: `c${minute}`, outcome: "answered" as const, at: at(minute), answer: "Yes", question: "Ship?", topicId: "d-1" }));
		await show([thread({ messages: [{ id: "n0", at: at(0), from: "user", text: "Start" }, { id: "n1", at: at(1), from: "agent", text: "Newest words" }] })], { open: [question({ at: at(6) })], settled });
		expect(screen.getByTestId("topic-message")).toHaveTextContent("Newest words");
	});

	it("folds what came before the third-last agent message, the user's words included, and cuts none", async () => {
		const user = userEvent.setup();
		const said = (minute: number, from: "user" | "agent") => ({ id: `n${minute}`, at: at(minute), from, text: `${from} ${minute}` });
		await show([thread({ messages: [said(1, "user"), said(2, "agent"), said(3, "user"), said(4, "agent"), said(5, "agent"), said(6, "user"), said(7, "agent")] })]);
		const drawn = () => screen.getAllByTestId("topic-message").map((each) => each.textContent?.trim());
		await waitFor(() => expect(drawn()).toEqual(["agent 4", "agent 5", "user 6", "agent 7"]));
		await user.click(screen.getByTestId("topic-earlier"));
		// The first message heads the card, so it is not drawn again.
		await waitFor(() => expect(drawn()).toEqual(["agent 2", "user 3", "agent 4", "agent 5", "user 6", "agent 7"]));
	});

	it("writes in a finished topic opened from its row", async () => {
		const user = userEvent.setup();
		// The live topic lacks the older question the page still has.
		request.readFinishedHarnessTopics.mockResolvedValue({ ...page([done()]), settled: [{ id: "q0", toolCallId: "c0", outcome: "answered", answer: "Ship it", at: at(4), topicId: "d-1", question: "Ship?" }] });
		await show([done()]);
		await user.click(screen.getByTestId("topic-filter-finished"));
		expect(await screen.findByTestId("topic-row")).toHaveTextContent("Ship it");
		await user.click(screen.getByTestId("topic-row"));
		await user.type(screen.getByTestId("topic-field"), "One more thing{Enter}");
		await waitFor(() => expect(request.replyHarnessDiscussion).toHaveBeenCalledWith(expect.objectContaining({ discussionId: "d-1", text: "One more thing" })));
	});

	it("lets a card go at once when the turn goes to the agent or to nobody", async () => {
		const said = (id: string, minute: number) => thread({ id, at: at(minute), messages: [{ id: `${id}-m`, at: at(minute), from: "user", text: `About ${id}` }] });
		await show([said("d-1", 1), said("d-2", 4)]);
		push([{ ...said("d-1", 1), turn: "agent" }, said("d-2", 4)]);
		expect(shownCards()).toEqual(["d-2"]);
		expect(screen.getByTestId("topic-filter-user")).toHaveTextContent("For you1");
		push([{ ...said("d-1", 1), turn: "agent" }, { ...said("d-2", 4), turn: "none" }], 1);
		expect(shownCards()).toEqual([]);
	});

	it("gives the next card's field the focus after an answer, unless the user has turned to something else", async () => {
		const user = userEvent.setup();
		const said = (id: string, minute: number) => thread({ id, at: at(minute), messages: [{ id: `${id}-m`, at: at(minute), from: "agent", text: id }] });
		await show([said("d-1", 1), said("d-2", 2), said("d-3", 3), said("d-4", 4)]);
		const field = (id: string) => within(card(id)).getByTestId("topic-field");
		await user.type(field("d-1"), "Go{Enter}");
		await waitFor(() => expect(field("d-2")).toHaveFocus());

		let deliver = () => {};
		request.replyHarnessDiscussion.mockReturnValueOnce(new Promise((done) => (deliver = () => done({ ok: true }))));
		await user.type(field("d-2"), "Later{Enter}");
		const outside = document.body.appendChild(document.createElement("p"));
		await user.click(outside);
		act(() => deliver());
		await waitFor(() => expect(shownCards()).toEqual(["d-3", "d-4"]));
		expect(document.body).toHaveFocus();
		outside.remove();
		// The button is disabled while the close is on its way.
		// Nor does it matter that the host's list says so together with the call's end.
		request.resolveHarnessDiscussion.mockImplementationOnce(async () => {
			const discussions = [thread({ ...said("d-3", 3), turn: "none", resolvedAt: at(9) }), said("d-4", 4)];
			window.dispatchEvent(new CustomEvent(HARNESS_EVENT, { detail: { projectId: "p1", taskId: "t1", runId: "", kind: "discussions", discussions } }));
		});
		await user.click(within(card("d-3")).getByTestId("topic-close"));
		await waitFor(() => expect(field("d-4")).toHaveFocus());
	});

	it("follows a topic that finishes while the user types into the Archive, with the words and the caret", async () => {
		const user = userEvent.setup();
		await show([thread()]);
		await user.type(screen.getByTestId("topic-field"), "half a thought{ArrowLeft}{ArrowLeft}");
		push([done({ resolvedBy: "agent" })], 1);
		await waitFor(() => expect(screen.getByTestId("topic-field")).toHaveFocus());
		expect(screen.getByTestId("topic-filter-finished")).toHaveAttribute("aria-pressed", "true");
		const field = screen.getByTestId<HTMLTextAreaElement>("topic-field");
		expect(field).toHaveValue("half a thought");
		expect([field.selectionStart, field.selectionEnd]).toEqual([12, 12]);
	});

	it("lets a card go when the user wrote or picked, and brings it back with the agent's next question", async () => {
		const user = userEvent.setup();
		const docs = thread({ id: "d-2", at: at(4), messages: [{ id: "n", at: at(4), from: "agent", text: "Docs are ready" }] });
		await show([thread(), docs], { open: [question()], settled: [] });
		await user.click(screen.getByRole("radio", { name: /Open it/ }));
		await user.click(within(card("d-1")).getByTestId("topic-send"));
		await waitFor(() => expect(shownCards()).toEqual(["d-2"]));
		await user.type(screen.getByTestId("topic-field"), "Thanks{Enter}");
		await waitFor(() => expect(shownCards()).toEqual([]));
		// The list as the host had it before either act brings nothing back.
		push([thread(), docs]);
		expect(shownCards()).toEqual([]);
		expect(screen.getByTestId("topic-filter-agent")).toHaveTextContent("In progress2");
		emit({ kind: "questions", questions: { open: [question({ id: "q2", toolCallId: "c2" })], settled: [] } });
		expect(shownCards()).toEqual(["d-1"]);
	});

	it("appends the next page of finished topics and keeps an opened card", async () => {
		const user = userEvent.setup();
		const next = { at: at(5), id: "d-3" };
		request.readFinishedHarnessTopics.mockResolvedValueOnce(page([done({ id: "d-3" })], next)).mockResolvedValueOnce(page([done({ id: "d-2" })]));
		await show([], undefined, 2);
		await user.click(screen.getByTestId("topic-filter-finished"));
		await user.click(await screen.findByTestId("topic-row"));
		expect(screen.getByTestId("topic-shown")).toHaveTextContent("1 of 2");
		await user.click(screen.getByTestId("topic-more"));
		await waitFor(() => expect(screen.getByTestId("topic-row")).toHaveAttribute("data-topic", "d-2"));
		expect(request.readFinishedHarnessTopics).toHaveBeenLastCalledWith({ projectId: "p1", taskId: "t1", after: next });
		expect(shownCards()).toEqual(["d-3"]);
		expect(screen.queryByTestId("topic-more")).toBeNull();
		await user.click(screen.getByTestId("topic-close"));
		expect(shownCards()).toEqual([]);
		expect(screen.getAllByTestId("topic-row").map((each) => each.dataset.topic)).toEqual(["d-3", "d-2"]);
		expect(request.resolveHarnessDiscussion).not.toHaveBeenCalled();
	});

	it("drops the archive's rows when the conversation was restarted", async () => {
		const user = userEvent.setup();
		request.readFinishedHarnessTopics.mockResolvedValueOnce(page([done({ id: "d-gone" })]));
		await show([], undefined, 1);
		await user.click(screen.getByTestId("topic-filter-finished"));
		expect(await screen.findByTestId("topic-row")).toHaveAttribute("data-topic", "d-gone");
		request.getHarnessConversation.mockResolvedValue({ ...conversation([]), sessionId: "s2" });
		emit({ kind: "restarted" });
		await waitFor(() => expect(screen.queryByTestId("topic-row")).toBeNull());
	});

	it("picks on one card without letting go of another card's pick", async () => {
		const user = userEvent.setup();
		const other = thread({ id: "d-2", at: at(4), messages: [{ id: "n", at: at(4), from: "user", text: "And the docs?" }] });
		await show([thread(), other], { open: [question(), question({ id: "q2", toolCallId: "c2", topicId: "d-2", options: ["Write them", "Later"] })], settled: [] });
		await user.click(screen.getByRole("radio", { name: /Open it/ }));
		await user.click(screen.getByRole("radio", { name: /Write them/ }));
		expect(screen.getByRole("radio", { name: /Open it/ })).toBeChecked();
		expect(screen.getByRole("radio", { name: /Write them/ })).toBeChecked();
	});

	it("does not count a card as read while its newest answer is off screen", async () => {
		// Everything but the agent's message is on screen: a sliver of a tall card.
		const seen = (onScreen: (target: Element) => boolean) =>
			vi.stubGlobal("IntersectionObserver", class {
				private readonly callback: IntersectionObserverCallback;
				constructor(callback: IntersectionObserverCallback) {
					this.callback = callback;
				}
				observe(target: Element) {
					this.callback([{ isIntersecting: onScreen(target), target } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
				}
				unobserve() {}
				disconnect() {}
			});
		vi.spyOn(document, "hasFocus").mockReturnValue(true);
		const user = userEvent.setup();
		const closed = done({ resolvedBy: "agent" });
		request.readFinishedHarnessTopics.mockResolvedValue(page([closed]));
		seen((target) => target.getAttribute("data-testid") === "topic-card");
		const first = await show([closed]);
		await user.click(screen.getByTestId("topic-filter-finished"));
		await user.click(await screen.findByTestId("topic-row"));
		expect(screen.getByTestId("topic-unread-dot")).toBeInTheDocument();
		expect(unreadAnswerTopics("t1")).toEqual(["d-1"]);
		first.unmount();
		// The tab comes back to the same opened card.
		seen((target) => target.getAttribute("data-testid") === "topic-message");
		await show([closed]);
		await waitFor(() => expect(screen.queryByTestId("topic-unread-dot")).toBeNull());
		// The Topics tab's dot follows the read, without a push from the host.
		expect(unreadAnswerTopics("t1")).toEqual([]);
		vi.unstubAllGlobals();
	});

	it("keeps the words typed in Topics apart from the same thread's margin card", async () => {
		const user = userEvent.setup();
		keepReplyDraft("t1", "d-1", "In the margin");
		const margin = replyDraftOf("t1", "d-1");
		await show([thread({ anchor: { entryId: "a1", quote: "q", before: "", after: "", nth: 0 } })]);
		expect(screen.getByTestId("topic-field")).toHaveValue("");
		await user.type(screen.getByTestId("topic-field"), "From Topics{Enter}");
		await waitFor(() => expect(request.replyHarnessDiscussion).toHaveBeenCalledWith(expect.objectContaining({ text: "From Topics" })));
		expect(request.replyHarnessDiscussion.mock.calls[0][0].messageId).not.toBe(margin?.messageId);
		expect(replyDraftOf("t1", "d-1")).toEqual(margin);
	});

	it("sends changed words as a new message after a send nobody can account for, and keeps the warning", async () => {
		const user = userEvent.setup();
		const first = await show([thread()]);
		request.replyHarnessDiscussion.mockRejectedValueOnce(new AnswerLostError("RPC connection closed"));
		request.getHarnessDelivery.mockResolvedValueOnce({ status: "unknown" });
		await user.type(screen.getByTestId("topic-field"), "Tomorrow{Enter}");
		await screen.findByRole("alert");
		first.unmount();
		await show([thread()]);
		expect(screen.getByRole("alert")).toBeInTheDocument();
		await user.type(screen.getByTestId("topic-field"), " at ten{Enter}");
		await waitFor(() => expect(request.replyHarnessDiscussion).toHaveBeenCalledTimes(2));
		const [lost, changed] = request.replyHarnessDiscussion.mock.calls.map(([params]) => params.messageId);
		expect(changed).not.toBe(lost);
	});

	it("moves a merged topic's unsent words into the one that took it, and opens that one by the old id", async () => {
		const user = userEvent.setup();
		await show([thread(), thread({ id: "d-2", at: at(4), messages: [{ id: "n", at: at(4), from: "user", text: "And the docs?" }] })]);
		const field = (id: string) => within(card(id)).getByTestId("topic-field");
		await user.type(field("d-1"), "Mine");
		await user.type(field("d-2"), "Theirs");
		push([thread({ absorbed: ["d-2"] })]);
		await waitFor(() => expect(field("d-1")).toHaveValue("Mine\nTheirs"));
		await waitFor(() => expect(field("d-1")).toHaveFocus());
		act(() => openTopic("t1", "d-2"));
		await waitFor(() => expect(within(card("d-1")).getByTestId("topic-field")).toHaveFocus());
	});

	it("lines up For you by when the turn came to the user: a topic that comes back goes last", async () => {
		const user = userEvent.setup();
		const said = (id: string, minute: number, from: "user" | "agent") => ({ id, at: at(minute), from, text: id });
		// `d-old` began first and has waited the shortest.
		const old = thread({ id: "d-old", at: at(1), turnAt: at(9), messages: [said("old-1", 9, "agent")] });
		const late = thread({ id: "d-late", at: at(2), turnAt: at(3), messages: [said("late-1", 3, "agent")] });
		await show([old, late]);
		expect(shownCards()).toEqual(["d-late", "d-old"]);
		await user.type(within(card("d-late")).getByTestId("topic-field"), "Go{Enter}");
		await waitFor(() => expect(shownCards()).toEqual(["d-old"]));
		push([old, { ...late, turnAt: at(12), messages: [...late.messages, said("late-2", 11, "user"), said("late-3", 12, "agent")] }]);
		expect(shownCards()).toEqual(["d-old", "d-late"]);
		await user.click(screen.getByTestId("topic-filter-user"));
		expect(shownCards()).toEqual(["d-old", "d-late"]);
	});

	it("counts a topic with two open questions once, and takes them off the Session tab's count", async () => {
		setTopicsChat("t1", true);
		await show([thread()], { open: [question(), question({ id: "q2" })], settled: [] });
		await waitFor(() => expect(topicCount("t1")).toBe(1));
		expect(decisionCount("t1")).toBe(0);
	});

	it("keeps unsent words while the tab is away, and pending ones cannot be sent twice", async () => {
		const user = userEvent.setup();
		const first = await show([thread()]);
		await user.type(screen.getByTestId("topic-field"), "half a thought");
		first.unmount();
		const second = await show([thread()]);
		expect(screen.getByTestId("topic-field")).toHaveValue("half a thought");

		let deliver = () => {};
		request.replyHarnessDiscussion.mockReturnValueOnce(new Promise((done) => (deliver = () => done({ ok: true }))));
		await user.type(screen.getByTestId("topic-field"), "{Enter}");
		second.unmount();
		await show([thread()]);
		await user.type(screen.getByTestId("topic-field"), "{Enter}");
		expect(screen.getByTestId("topic-send")).toBeDisabled();
		act(() => deliver());
		await waitFor(() => expect(screen.getByTestId("topic-field")).toHaveValue(""));
		expect(request.replyHarnessDiscussion).toHaveBeenCalledTimes(1);
	});
});
