import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessConversation, HarnessTranscriptMessage } from "../../../shared/harness-conversation";
import { applyProfileEdit, emptyUserProfile, type KnowledgeLevel, type ProfileTopic, type UserProfile, type UserProfileEdit } from "../../../shared/user-profile";
import HarnessConversationView from "../../components/HarnessConversationView";
import { I18nProvider } from "../../i18n";
import { OPEN_SETTINGS_SECTION_EVENT } from "../../state";
import { setStreamerMode } from "../../streamer-mode";
import { installImmediateIntersectionObserver } from "../../test-utils/immediate-intersection";
import { _forgetUserProfile } from "../../user-profile-live";
import { answerOpening } from "../AnswerTopics";
import { _resetComposerMemory } from "../HarnessComposer";

const host = vi.hoisted(() => ({ profile: null as unknown, clock: 1_000 }));
const request = vi.hoisted(() => ({
	getHarnessConversation: vi.fn(),
	sendHarnessMessage: vi.fn(async () => ({ runId: "r9" })),
	listHarnessModels: vi.fn(async () => []),
	listHarnessSkills: vi.fn(async () => ({ scope: "own:/w", skills: [] })),
	listExtensions: vi.fn(async () => ({ enabled: true, extensions: [] })),
	getAgentRateLimits: async () => null,
	getHarnessUsage: vi.fn(async () => null),
	getUserProfile: vi.fn(async () => host.profile),
	setAnswerLevel: vi.fn(),
	editUserProfile: vi.fn(),
}));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false, getRpcConnectionState: () => "connected" }));
const toast = vi.hoisted(() => ({ error: vi.fn(), info: vi.fn(), success: vi.fn() }));
vi.mock("../../toast", () => ({ toast }));

installImmediateIntersectionObserver();

const at = (minute: number, second = 0) => new Date(Date.UTC(2026, 11, 24, 10, minute, second)).toISOString();
const stats = { elapsedMs: 4_000, waitedMs: 0, modelCalls: 1, toolCalls: 0, failedToolCalls: 0, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, subagentTokens: 0, costUsd: null };
const say = (id: string, minute: number, text: string): HarnessTranscriptMessage => ({ id, role: "assistant", at: at(minute, 5), blocks: [{ kind: "text", text }] });
const ask = (id: string, minute: number): HarnessTranscriptMessage => ({ id, role: "user", at: at(minute), text: `question ${id}` });

function conversation(over: Partial<HarnessConversation> = {}): HarnessConversation {
	return {
		messages: [ask("u1", 1), say("a1", 1, "## The planner skipped it\n\nBecause."), ask("u2", 2), say("a2", 2, "Retry with one key.")],
		truncated: false, sessionId: "s1", runningRunId: null, runningMessage: null,
		runStarts: { r1: at(1), r2: at(2) },
		runStats: { r1: stats, r2: stats },
		runTopics: { r1: [{ id: "sql", level: "working" }], r2: [{ id: "be", level: "working" }, { id: "sql", level: "expert" }] },
		interrupted: false, newerVersion: false, queued: 0,
		queue: { items: [], together: true, held: false, waitsFor: null },
		questions: { open: [], settled: [] }, approval: null, extensionFailure: null, unsentTurn: null,
		composer: { account: { id: "acc-1", label: "Work", signedIn: true, status: "ready" }, choice: { accountId: "acc-1", model: { provider: "fake", id: "m" }, thinkingLevel: null } },
		...over,
	};
}

const backend: ProfileTopic = { id: "be", name: "Backend", level: "working", setBy: "agent", levelAt: 5, reason: "asked what a queue is", taskSeq: 12 };
const sql: ProfileTopic = { id: "sql", name: "SQL", level: "expert", setBy: "person", levelAt: 4 };
const profileOf = (over: Partial<UserProfile> = {}): UserProfile => ({ ...emptyUserProfile(), topics: [backend, sql], ...over });

async function open(over: Partial<HarnessConversation> = {}, profile = profileOf()) {
	host.profile = profile;
	request.getHarnessConversation.mockResolvedValue(conversation(over));
	render(<I18nProvider><HarnessConversationView projectId="p1" taskId="t1" navigate={vi.fn()} /></I18nProvider>);
	await screen.findByTestId("harness-composer");
	await act(async () => {});
}
const labels = () => screen.queryAllByTestId("harness-answer-topics");
const card = () => screen.getByTestId("harness-answer-topics-card");
const openCard = async (index = 1) => {
	await waitFor(() => expect(labels().length).toBeGreaterThan(index));
	await userEvent.click(labels()[index]);
	return card();
};
const topicIn = (index: number) => within(within(card()).getAllByTestId("harness-answer-topic")[index]);
const level = (index: number, name: string) => topicIn(index).getByRole("button", { name: new RegExp(`^${name}`) });
const stored = (id: string) => (host.profile as UserProfile).topics.find((topic) => topic.id === id);

beforeEach(() => {
	vi.clearAllMocks();
	_resetComposerMemory();
	_forgetUserProfile();
	setStreamerMode(false);
	const edit = async ({ edit: change }: { edit: UserProfileEdit }) => {
		host.profile = applyProfileEdit(host.profile as UserProfile, change, ++host.clock, "new");
		return host.profile as UserProfile;
	};
	request.setAnswerLevel.mockImplementation(edit);
	request.editUserProfile.mockImplementation(edit);
});

describe("the label under an answer", () => {
	it("names the main topic and its level, counts the rest, and rests in sight on the last answer only", async () => {
		await open();
		await waitFor(() => expect(labels()).toHaveLength(2));
		expect(labels()[1]).toHaveAccessibleName("Backend: intermediate, 1 more topic. Change level");
		expect(labels()[1]).toHaveTextContent("+1");
		expect(labels()[1].className).not.toContain("opacity-0");
		// The level that answer was written for, whatever the topic is at now.
		expect(labels()[0]).toHaveAccessibleName(/^SQL: intermediate/);
		expect(labels()[0].className).toMatch(/opacity-0.*focus-visible:opacity-100.*group-hover\/turn:opacity-100/);
	});

	it("is gone in streamer mode, with the profile or the labels off, and for topics the profile no longer has", async () => {
		await open();
		await waitFor(() => expect(labels()).toHaveLength(2));
		act(() => setStreamerMode(true));
		expect(labels()).toHaveLength(0);
		act(() => setStreamerMode(false));
		const push = (profile: UserProfile) => act(() => void window.dispatchEvent(new CustomEvent("rpc:userProfileUpdated", { detail: { profile } })));
		push(profileOf({ enabled: false }));
		expect(labels()).toHaveLength(0);
		push(profileOf({ answerLabels: false }));
		expect(labels()).toHaveLength(0);
		push(profileOf({ topics: [sql] }));
		expect(labels()[1]).toHaveAccessibleName("SQL: expert. Change level");
		push(profileOf({ topics: [] }));
		expect(labels()).toHaveLength(0);
	});

	it("shows on no stopped answer, and none where the agent named no topic", async () => {
		await open({ runTopics: { r1: [{ id: "sql", level: "expert" }] } });
		await waitFor(() => expect(labels()).toHaveLength(1));
	});
});

describe("the card", () => {
	it("has a scale per topic, the main one first, and one part for this answer", async () => {
		await open();
		await openCard();
		expect(within(card()).getAllByTestId("harness-answer-topic")).toHaveLength(2);
		expect(topicIn(0).getByRole("heading")).toHaveTextContent("Backend");
		expect(level(0, "Intermediate")).toHaveAttribute("aria-pressed", "true");
		expect(level(0, "Intermediate")).toHaveFocus();
		expect(topicIn(1).getByRole("heading")).toHaveTextContent("SQL");
		expect(level(1, "Expert")).toHaveAttribute("aria-pressed", "true");
		expect(within(card()).getAllByText("Only this answer")).toHaveLength(1);
	});

	it("changes one topic and undoes it with the whole earlier record", async () => {
		await open();
		await openCard();
		await userEvent.click(level(0, "Expert"));
		await waitFor(() => expect(topicIn(0).getByRole("status")).toHaveTextContent("Now expert, from the next answer."));
		expect(request.setAnswerLevel).toHaveBeenCalledWith({ projectId: "p1", taskId: "t1", edit: { type: "setLevel", id: "be", level: "expert" }, written: "working" });
		expect(stored("be")).toMatchObject({ level: "expert", setBy: "person" });
		expect(labels()[1]).toHaveTextContent("Backend: expert");
		expect(topicIn(1).queryByText("Undo")).toBeNull();
		await userEvent.click(topicIn(0).getByText("Undo"));
		await waitFor(() => expect(stored("be")).toEqual(backend));
		expect(topicIn(0).getByRole("status")).toHaveTextContent("Put back: intermediate.");
		expect(level(0, "Intermediate")).toHaveFocus();
		expect(topicIn(0).queryByText("Undo")).toBeNull();
	});

	it("undoes to the record before the first of several changes, and picking the old level is an Undo", async () => {
		await open();
		await openCard();
		await userEvent.click(level(0, "Expert"));
		await waitFor(() => expect(stored("be")?.level).toBe("expert"));
		await userEvent.click(level(0, "Newcomer"));
		await waitFor(() => expect(stored("be")?.level).toBe("newcomer"));
		await userEvent.click(level(0, "Intermediate"));
		await waitFor(() => expect(stored("be")).toEqual(backend));
	});

	it("says so when the answer already has the level, and changes nothing", async () => {
		await open();
		await openCard();
		await userEvent.click(level(0, "Intermediate"));
		expect(topicIn(0).getByRole("status")).toHaveTextContent("This answer already has this level. To change just this answer, rewrite it.");
		await userEvent.keyboard("{Escape}");
		await openCard(0);
		await userEvent.click(level(0, "Expert"));
		expect(topicIn(0).getByRole("status")).toHaveTextContent("The next answer already gets this level: expert.");
		expect(request.setAnswerLevel).not.toHaveBeenCalled();
	});

	it("offers no Undo once the topic changed elsewhere, and says why a refused change failed", async () => {
		await open();
		await openCard();
		await userEvent.click(level(0, "Expert"));
		await waitFor(() => expect(topicIn(0).getByText("Undo")).toBeInTheDocument());
		act(() => void window.dispatchEvent(new CustomEvent("rpc:userProfileUpdated", { detail: { profile: profileOf({ topics: [{ ...backend, level: "newcomer" as KnowledgeLevel }, sql] }) } })));
		expect(topicIn(0).queryByText("Undo")).toBeNull();
		request.setAnswerLevel.mockRejectedValueOnce(new Error("user-profile:gone"));
		await userEvent.click(level(0, "Expert"));
		await waitFor(() => expect(toast.error).toHaveBeenCalledWith("This topic is no longer in the list.", expect.anything()));
	});

	it("rewrites this answer as a message of the user's, only on their click, and leaves the level alone", async () => {
		await open();
		await openCard();
		expect(request.sendHarnessMessage).not.toHaveBeenCalled();
		await userEvent.click(within(card()).getByText("Rewrite deeper"));
		expect(request.sendHarnessMessage).toHaveBeenCalledWith({ projectId: "p1", taskId: "t1", text: expect.stringMatching(/^Rewrite your last answer in more depth/) });
		expect(request.setAnswerLevel).not.toHaveBeenCalled();
		expect(screen.queryByTestId("harness-answer-topics-card")).toBeNull();
		await openCard(0);
		await userEvent.click(within(card()).getByText("Rewrite simpler"));
		expect(request.sendHarnessMessage).toHaveBeenLastCalledWith({ projectId: "p1", taskId: "t1", text: expect.stringContaining('that begins "The planner skipped it"') });
	});

	it("waits with a rewrite while the agent works, and still takes a level", async () => {
		await open({ runningRunId: "r3" });
		await openCard(0);
		const button = within(card()).getByText("Rewrite simpler");
		expect(button).toHaveAttribute("aria-disabled", "true");
		expect(button).toHaveAccessibleDescription("You can rewrite once the agent finishes.");
		fireEvent.click(button);
		expect(request.sendHarnessMessage).not.toHaveBeenCalled();
		await userEvent.click(level(0, "Newcomer"));
		await waitFor(() => expect(stored("sql")?.level).toBe("newcomer"));
	});

	it("closes on Escape with the focus back on the label, and on a click outside", async () => {
		await open();
		await openCard();
		await userEvent.keyboard("{Escape}");
		expect(screen.queryByTestId("harness-answer-topics-card")).toBeNull();
		expect(labels()[1]).toHaveFocus();
		await openCard();
		await userEvent.click(screen.getByTestId("harness-transcript"));
		expect(screen.queryByTestId("harness-answer-topics-card")).toBeNull();
	});

	it("turns the labels off everywhere, saying where to get them back, and opens the profile", async () => {
		const opened = vi.fn();
		window.addEventListener(OPEN_SETTINGS_SECTION_EVENT, opened);
		await open();
		await openCard();
		await userEvent.click(within(card()).getByText("Open profile"));
		expect((opened.mock.calls[0][0] as CustomEvent).detail).toBe("profile");
		await openCard();
		await userEvent.click(within(card()).getByText("Don't show under answers"));
		await waitFor(() => expect(labels()).toHaveLength(0));
		expect(request.editUserProfile).toHaveBeenCalledWith({ edit: { type: "answerLabels", shown: false } });
		expect(toast.info).toHaveBeenCalledWith(expect.stringContaining("turn them back on in your profile"), expect.anything());
		window.removeEventListener(OPEN_SETTINGS_SECTION_EVENT, opened);
	});
});

describe("a level the agent recorded for this answer", () => {
	const guessed = (over: object = {}) => ({ runTopics: { r1: [{ id: "sql", guess: {} }], r2: [{ id: "be", guess: {}, ...over }, { id: "sql", level: "expert" as const }] } });
	const rows = () => screen.queryAllByTestId("harness-level-guess");
	const row = async () => {
		await waitFor(() => expect(rows()).toHaveLength(1));
		return within(screen.getByTestId("harness-level-guess"));
	};

	it("shows open under the last answer with the level chosen and why; an older one keeps the label", async () => {
		await open(guessed());
		const shown = await row();
		expect(shown.getByRole("heading")).toHaveTextContent("Backend");
		expect(shown.getByRole("button", { name: "Intermediate" })).toHaveAttribute("aria-pressed", "true");
		expect(shown.getByRole("status")).toHaveTextContent("The agent's estimate: asked what a queue is");
		expect(shown.queryByText(/model providers/)).toBeNull();
		expect(labels().map((each) => each.textContent)).toEqual(["SQL", "SQL: expert"]);
	});

	it("explains the profile with the first record ever", async () => {
		await open(guessed({ guess: { first: true } }));
		expect((await row()).getByText(/All your agents and their model providers get these records/)).toBeInTheDocument();
	});

	it("changes in one press, and Undo brings the agent's record back", async () => {
		await open(guessed());
		await userEvent.click((await row()).getByRole("button", { name: "Expert" }));
		await waitFor(() => expect(stored("be")).toMatchObject({ level: "expert", setBy: "person" }));
		expect((await row()).getByRole("status")).toHaveTextContent("Now expert, from the next answer.");
		await userEvent.click((await row()).getByText("Undo"));
		await waitFor(() => expect(stored("be")).toEqual(backend));
	});

	it("goes in one press for good, and Undo brings it back", async () => {
		await open(guessed());
		await userEvent.click((await row()).getByRole("button", { name: "Remove Backend from your profile" }));
		await waitFor(() => expect(stored("be")).toBeUndefined());
		expect((host.profile as UserProfile).removed).toHaveLength(1);
		expect((await row()).getByRole("status")).toHaveTextContent("Backend is no longer in your profile, and agents will not add it again.");
		await userEvent.click((await row()).getByText("Undo"));
		await waitFor(() => expect(stored("be")).toEqual(backend));
		expect((host.profile as UserProfile).removed).toBeUndefined();
	});

	it("is no guess once the user set the level, and hidden in streamer mode", async () => {
		await open(guessed(), profileOf({ topics: [{ ...backend, setBy: "person" }, sql] }));
		await waitFor(() => expect(labels()).toHaveLength(2));
		expect(rows()).toHaveLength(0);
		act(() => void window.dispatchEvent(new CustomEvent("rpc:userProfileUpdated", { detail: { profile: profileOf() } })));
		await row();
		act(() => setStreamerMode(true));
		expect(rows()).toHaveLength(0);
	});
});

it("names an older answer by its first words, never by a UI block or code", () => {
	const text = (value: string) => [{ kind: "thinking", text: "hidden" }, { kind: "text", text: value }];
	expect(answerOpening(text("```dev3\n<div class=\"card\">Card</div>\n```\n\n- **Use** a `key`"))).toBe("Use a key");
	expect(answerOpening(text("```ts\nconst unclosed = 1;"))).toBe("");
	expect(answerOpening(text(`# ${"word ".repeat(40)}`))).toMatch(/^word .{60,80}…$/);
	expect(answerOpening([])).toBe("");
});
