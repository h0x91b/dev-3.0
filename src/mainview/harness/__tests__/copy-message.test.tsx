// dev3-test: real-locales (checks the Russian labels; see src/mainview/i18n/test-dictionaries.ts)
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessConversation, HarnessTranscriptMessage } from "../../../shared/harness-conversation";
import HarnessConversationView from "../../components/HarnessConversationView";
import { I18nProvider } from "../../i18n";
import { installImmediateIntersectionObserver } from "../../test-utils/immediate-intersection";
import { _resetComposerMemory } from "../HarnessComposer";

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
		composer: { account: { id: "acc-1", label: "Work", signedIn: true, status: "ready" }, choice },
		...over,
	};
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
});

