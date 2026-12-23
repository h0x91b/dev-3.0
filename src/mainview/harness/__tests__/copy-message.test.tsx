// dev3-test: real-locales (checks the Russian labels; see src/mainview/i18n/test-dictionaries.ts)
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessConversation, HarnessConversationEvent, HarnessTranscriptMessage } from "../../../shared/harness-conversation";
import { renderCoordinatorBoardDelta } from "../../../shared/coordinator-board";
import { buildReviewPrompt } from "../../../shared/review";
import HarnessConversationView from "../../components/HarnessConversationView";
import { I18nProvider } from "../../i18n";
import { installImmediateIntersectionObserver } from "../../test-utils/immediate-intersection";
import { _resetComposerMemory } from "../HarnessComposer";
import { HARNESS_EVENT } from "../useHarnessConversation";

const request = vi.hoisted(() => ({
	getAgentRateLimits: async () => null,
	getHarnessConversation: vi.fn(),
	sendHarnessMessage: vi.fn(),
	editHarnessMessage: vi.fn(),
	abortHarnessTurn: vi.fn(),
	listHarnessModels: vi.fn(),
	listHarnessSkills: vi.fn(),
	listExtensions: vi.fn(),
	getHarnessUsage: vi.fn(),
	readHarnessImage: vi.fn(async () => ({ dataUrl: null })),
	readHarnessMessageImage: vi.fn(async () => ({ dataUrl: null })),
	compactHarnessConversation: vi.fn(),
}));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false, getRpcConnectionState: () => "connected" }));
const toastError = vi.hoisted(() => vi.fn());
vi.mock("../../toast", () => ({ toast: { error: toastError, info: vi.fn(), success: vi.fn() } }));

installImmediateIntersectionObserver();

const ids = { projectId: "p1", taskId: "t1" };
const choice = { accountId: "acc-1", model: { provider: "fake", id: "fake-markdown" }, thinkingLevel: null };

function conversation(over: Partial<HarnessConversation> = {}): HarnessConversation {
	return {
		messages: [],
		truncated: false, sessionId: "session-1",
		runningRunId: null,
		runningMessage: null,
		runStarts: {},
		runStats: {},
		interrupted: false,
		newerVersion: false,
		queued: 0,
		queue: { items: [], together: true, held: false, waitsFor: null },
		questions: { open: [], settled: [] },
		approval: null,
		extensionFailure: null,
		unsentTurn: null,
		composer: { account: { id: "acc-1", label: "Work", email: null, signedIn: true, status: "ready" }, choice },
		...over,
	};
}

type EventBody = HarnessConversationEvent extends infer E ? (E extends unknown ? Omit<E, "projectId" | "taskId"> : never) : never;
function push(event: EventBody) {
	act(() => {
		window.dispatchEvent(new CustomEvent(HARNESS_EVENT, { detail: { ...ids, ...event } }));
	});
}

async function renderView() {
	render(
		<I18nProvider>
			<HarnessConversationView {...ids} navigate={vi.fn()} />
		</I18nProvider>,
	);
	await screen.findByTestId("harness-composer");
}

const FINAL = "## Plan\n\nHere is **what I would do**:\n\n1. Read `README.md`\n   - nested *item*\n\n```ts\nfunction answer() {\n\treturn 6 * 7;   // trailing spaces kept   \n}\n```\n\n| Step | State |\n| --- | --- |\n| read | done |\n\nSee [the docs](https://example.com/docs).  \nnext line.\n\n```dev3\n{\"type\":\"stats\",\"items\":[]}\n```";
const BOARD = '<dev3-board at="2026-12-21T10:42:00.000Z" project="p" live="1" finished-24h="0">\nBOARD_PRIVATE\n</dev3-board>';
const stats = { elapsedMs: 4_000, waitedMs: 0, modelCalls: 2, toolCalls: 1, failedToolCalls: 0, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, subagentTokens: 0, costUsd: null };

/** Two turns: the first split by a thought and a tool across two messages, the second one plain reply. */
function history(): HarnessTranscriptMessage[] {
	return [
		{
			id: "u1",
			role: "user",
			at: "2026-12-21T10:00:00.000Z",
			text: `${BOARD}\nCheck  the\tfolder\n\n- keep *this*`,
			parts: [
				{ kind: "agent-message", from: { kind: "task", ref: "<seq:2>", title: "A peer" }, subject: "status", body: "PEER_PRIVATE" },
				{ kind: "text", text: `${BOARD}\nCheck  the\tfolder\n\n- keep *this*` },
				{ kind: "pasted", index: 0, lines: 30, chars: 900 },
			],
		},
		{
			id: "a1",
			role: "assistant",
			at: "2026-12-21T10:00:01.000Z",
			blocks: [
				{ kind: "thinking", text: "THOUGHT_PRIVATE" },
				{ kind: "text", text: "Let me check the folder first." },
				{ kind: "tool", id: "c1", name: "bash", args: { command: "echo TOOL_PRIVATE" }, result: { text: "TOOL_PRIVATE", isError: false } },
			],
		},
		{ id: "a2", role: "assistant", at: "2026-12-21T10:00:02.000Z", blocks: [{ kind: "text", text: FINAL }] },
		{ id: "u2", role: "user", at: "2026-12-21T10:01:00.000Z", text: "Thanks" },
		{ id: "a3", role: "assistant", at: "2026-12-21T10:01:01.000Z", blocks: [{ kind: "text", text: "You're welcome." }] },
	];
}

const writeText = vi.fn();
beforeEach(() => {
	vi.clearAllMocks();
	_resetComposerMemory();
	writeText.mockReset().mockResolvedValue(undefined);
	Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
	request.listHarnessModels.mockResolvedValue([]);
	request.listHarnessSkills.mockResolvedValue({ scope: "own:", skills: [] });
	request.listExtensions.mockResolvedValue({ enabled: true, extensions: [] });
	request.getHarnessUsage.mockResolvedValue({ tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextTokens: null, model: null, costUsd: null, subscription: false, replies: 0, freedTokens: 0, contextFreed: 0 });
});
afterEach(() => localStorage.removeItem("dev3-locale"));

describe("Copy as Markdown on a reply", () => {
	it("copies the turn's authored Markdown in order, without thoughts, tool calls, envelopes or UI", async () => {
		request.getHarnessConversation.mockResolvedValue(
			conversation({
				messages: history(),
				runStarts: { "run-1": "2026-12-21T10:00:00.000Z", "run-2": "2026-12-21T10:01:00.000Z" },
				runStats: { "run-1": stats, "run-2": stats },
			}),
		);
		await renderView();
		const copies = await screen.findAllByTestId("harness-copy-reply");
		// One per ended turn, under its last message, beside the turn's figures.
		expect(copies).toHaveLength(2);
		expect(copies[0].closest('[data-testid="harness-turn-actions"]')).toContainElement(screen.getAllByTestId("harness-turn-footer")[0]);
		await userEvent.click(copies[0]);
		expect(writeText).toHaveBeenCalledTimes(1);
		expect(writeText.mock.calls[0][0]).toBe(`Let me check the folder first.\n\n${FINAL}`);
		await userEvent.click(copies[1]);
		expect(writeText.mock.calls[1][0]).toBe("You're welcome.");
		await waitFor(() => expect(copies[1]).toHaveAccessibleName("Copied"));
		expect(writeText.mock.calls.join()).not.toMatch(/PRIVATE|Copied|Copy as|10:0|0:04/);
	});

	it("shows the newest reply's Copy at rest and an older one on hover, focus or touch", async () => {
		request.getHarnessConversation.mockResolvedValue(conversation({ messages: history() }));
		await renderView();
		const [older, newest] = await screen.findAllByTestId("harness-copy-reply");
		expect(older.className).toContain("opacity-0");
		expect(older.className).toContain("group-hover/turn:opacity-100");
		expect(older.className).toContain("focus-visible:opacity-100");
		expect(older.className).toContain("[@media(hover:none)]:opacity-100");
		expect(newest.className).not.toContain("opacity-0");
	});

	it("is a keyboard button with a name, and says Copied, also to a screen reader", async () => {
		request.getHarnessConversation.mockResolvedValue(conversation({ messages: history() }));
		await renderView();
		const [, newest] = await screen.findAllByRole("button", { name: "Copy as Markdown" });
		newest.focus();
		await userEvent.keyboard("{Enter}");
		expect(writeText).toHaveBeenLastCalledWith("You're welcome.");
		await waitFor(() => expect(newest).toHaveAccessibleName("Copied"));
		expect(newest.dataset.copied).toBe("true");
		expect(within(newest).getByRole("status")).toHaveTextContent("Copied");
		expect(toastError).not.toHaveBeenCalled();
	});

	it("says so when the copy fails, on screen and to a screen reader", async () => {
		writeText.mockRejectedValue(new Error("denied"));
		const exec = vi.fn(() => false);
		Object.defineProperty(document, "execCommand", { value: exec, configurable: true });
		request.getHarnessConversation.mockResolvedValue(conversation({ messages: history() }));
		await renderView();
		const [, newest] = await screen.findAllByTestId("harness-copy-reply");
		fireEvent.click(newest);
		await waitFor(() => expect(newest).toHaveAccessibleName("Could not copy"));
		expect(newest.dataset.copied).toBe("false");
		expect(within(newest).getByRole("status")).toHaveTextContent("Could not copy");
		expect(toastError).toHaveBeenCalledWith("Could not copy");
	});

	it("offers no Copy on a turn of tools alone", async () => {
		request.getHarnessConversation.mockResolvedValue(
			conversation({
				messages: [
					{ id: "u1", role: "user", at: "", text: "run it" },
					{ id: "a1", role: "assistant", at: "", blocks: [{ kind: "tool", id: "c1", name: "bash", args: { command: "ls" }, result: { text: "x", isError: false } }] },
				],
			}),
		);
		await renderView();
		await screen.findByTestId("harness-agent-message");
		expect(screen.queryByTestId("harness-copy-reply")).toBeNull();
	});

	it("has no Copy while the reply streams, and copies the stored reply once the turn ends", async () => {
		request.getHarnessConversation.mockResolvedValue(conversation());
		await renderView();
		push({ runId: "run-1", kind: "turn-started", prompt: "hello", at: "2026-12-21T10:00:00.000Z" });
		push({ runId: "run-1", kind: "assistant-delta", delta: "Hi **th" });
		push({ runId: "run-1", kind: "assistant-delta", delta: "ere**\n\n```sh\nls\n```" });
		expect(screen.getByTestId("harness-reply-markdown")).toBeInTheDocument();
		expect(screen.queryByTestId("harness-copy-reply")).toBeNull();
		// The prompt is the user's own and complete already.
		expect(screen.getByTestId("harness-copy-message")).toBeInTheDocument();
		request.getHarnessConversation.mockResolvedValue(
			conversation({
				messages: [
					{ id: "u1", role: "user", text: "hello", at: "2026-12-21T10:00:00.000Z" },
					{ id: "a1", role: "assistant", blocks: [{ kind: "text", text: "Hi **there**\n\n```sh\nls\n```" }], at: "2026-12-21T10:00:01.000Z" },
				],
				runStarts: { "run-1": "2026-12-21T10:00:00.000Z" },
				runStats: { "run-1": stats },
			}),
		);
		push({ runId: "run-1", kind: "turn-ended", outcome: "completed" });
		const copy = await screen.findByTestId("harness-copy-reply");
		fireEvent.click(copy);
		expect(writeText).toHaveBeenCalledWith("Hi **there**\n\n```sh\nls\n```");
		await waitFor(() => expect(copy).toHaveAccessibleName("Copied"));
	});

	it("keeps the code block's own Copy and the reply's text outside the button", async () => {
		request.getHarnessConversation.mockResolvedValue(conversation({ messages: history() }));
		await renderView();
		await screen.findAllByTestId("harness-copy-reply");
		expect(screen.getAllByTestId("harness-reply-code-copy").length).toBeGreaterThan(0);
		for (const button of screen.getAllByTestId("harness-copy-reply")) {
			expect(button.closest('[data-testid="harness-reply-markdown"]')).toBeNull();
			expect(button.textContent).toBe(button.querySelector('[role="status"]')?.textContent);
		}
	});
});

describe("Copy on the user's own message", () => {
	it("copies the typed text exactly, without the envelopes, peer messages or pasted chips around it", async () => {
		request.getHarnessConversation.mockResolvedValue(conversation({ messages: history() }));
		await renderView();
		const copies = await screen.findAllByTestId("harness-copy-message");
		// The peer's message and the board are rows of their own, with no Copy.
		expect(copies).toHaveLength(2);
		expect(copies[0]).toHaveAccessibleName("Copy message");
		expect(copies[0].className).toContain("group-hover:opacity-100");
		fireEvent.click(copies[0]);
		expect(writeText).toHaveBeenCalledWith("Check  the\tfolder\n\n- keep *this*");
		await waitFor(() => expect(copies[0]).toHaveAccessibleName("Copied"));
		fireEvent.click(copies[1]);
		expect(writeText).toHaveBeenLastCalledWith("Thanks");
		await waitFor(() => expect(copies[1]).toHaveAccessibleName("Copied"));
	});

	it("leaves out review comments, a board delta and the images' size labels, and keeps the typed text whole", async () => {
		const now = new Date("2026-12-21T10:42:00.000Z");
		const reviews = buildReviewPrompt([{ id: "c1aaaaaa", anchor: { kind: "chat-text", excerpt: "the header" }, comment: "REVIEW_PRIVATE margin", origin: "local", author: null }]);
		const delta = renderCoordinatorBoardDelta(
			{ at: now.toISOString(), since: "2026-12-21T10:41:34.000Z", projectName: "dev-3.0", liveCount: 2, finishedCount: 0, live: [{ taskId: "30490000-aaaa-bbbb-cccc-dddddddddddd", seq: 3049, variantIndex: null, seqShared: false, title: "BOARD_PRIVATE", priority: "P2", column: "Your Review", hibernated: false, draft: false, columnSince: "2026-12-21T10:01:00.000Z", finishedAt: null }], finished: [], removed: [], omitted: 0 },
			now,
		);
		const typed = "  Keep   this\n\n```sh\nls -la   \n```";
		request.getHarnessConversation.mockResolvedValue(
			conversation({ messages: [{ id: "u1", role: "user", at: now.toISOString(), text: `${typed}\n\n${reviews}\n\n${delta}`, images: [{ index: 0, mimeType: "image/png", width: 1234, height: 567, bytes: 2048 }] }] }),
		);
		await renderView();
		await screen.findByTestId("harness-reviews");
		await screen.findByTestId("harness-event-board");
		const card = (await screen.findByTestId("harness-copy-message")).closest('[data-testid="harness-user-message"]') as HTMLElement;
		expect(card).toHaveTextContent("1234 × 567");
		const copies = screen.getAllByTestId("harness-copy-message");
		expect(copies).toHaveLength(1);
		fireEvent.click(copies[0]);
		expect(writeText).toHaveBeenCalledWith(typed);
		expect(writeText.mock.calls.join()).not.toMatch(/PRIVATE|<reviews|<dev3-board|1234|567|2\.0 KB|---/);
		await waitFor(() => expect(copies[0]).toHaveAccessibleName("Copied"));
	});

	it("keeps Edit beside Copy on the newest message", async () => {
		request.getHarnessConversation.mockResolvedValue(conversation({ messages: history() }));
		await renderView();
		const copies = await screen.findAllByTestId("harness-copy-message");
		const card = copies[1].closest('[data-testid="harness-user-message"]') as HTMLElement;
		expect(within(card).getByTestId("harness-edit-message")).toBeInTheDocument();
	});
});

describe("localized labels", () => {
	it("names both actions in Russian", async () => {
		localStorage.setItem("dev3-locale", "ru");
		request.getHarnessConversation.mockResolvedValue(conversation({ messages: history() }));
		await renderView();
		expect(await screen.findAllByRole("button", { name: "Скопировать как Markdown" })).toHaveLength(2);
		expect(screen.getAllByRole("button", { name: "Скопировать сообщение" })).toHaveLength(2);
	});
});
