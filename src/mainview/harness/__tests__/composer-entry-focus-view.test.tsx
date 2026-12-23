import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessConversation } from "../../../shared/harness-conversation";
import HarnessConversationView from "../../components/HarnessConversationView";
import { I18nProvider } from "../../i18n";
import { installImmediateIntersectionObserver } from "../../test-utils/immediate-intersection";
import { ENTRY_GESTURE_MS, _noteGestureForTests, _resetComposerEntryForTests } from "../composer-entry-focus";
import { _resetComposerMemory } from "../HarnessComposer";

const NO_USAGE = { tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextTokens: null, model: null, costUsd: null, subscription: false, replies: 0, freedTokens: 0, contextFreed: 0 };
const answers = vi.hoisted(() => ({ conversation: null as unknown }));
const request = vi.hoisted(() => {
	const fns = new Map<PropertyKey, ReturnType<typeof vi.fn>>();
	return new Proxy({}, { get: (_, name) => fns.get(name) ?? fns.set(name, vi.fn()).get(name) }) as Record<string, ReturnType<typeof vi.fn>>;
});
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false, getRpcConnectionState: () => "connected" }));
vi.mock("../../toast", () => ({ toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() } }));

installImmediateIntersectionObserver();

function conversation(over: Partial<HarnessConversation> = {}): HarnessConversation {
	return {
		messages: [], truncated: false, sessionId: "session-1", runningRunId: null, runningMessage: null, runStarts: {}, runStats: {}, interrupted: false, newerVersion: false,
		queued: 0, queue: { items: [], together: true, held: false, waitsFor: null }, questions: { open: [], settled: [] }, approval: null, extensionFailure: null, unsentTurn: null,
		composer: { account: { id: "acc-1", label: "Work", email: null, signedIn: true, status: "ready" }, choice: { accountId: "acc-1", model: { provider: "fake", id: "fake-text" }, thinkingLevel: null } },
		...over,
	};
}

const input = () => screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;

function open() {
	return render(
		<I18nProvider>
			<div data-task-workspace="t1">
				<HarnessConversationView projectId="p1" taskId="t1" navigate={vi.fn()} />
			</div>
		</I18nProvider>,
	);
}

beforeEach(() => {
	_resetComposerEntryForTests();
	_resetComposerMemory();
	answers.conversation = conversation();
	request.getHarnessConversation.mockImplementation(async () => answers.conversation);
	request.getHarnessUsage.mockResolvedValue(NO_USAGE);
	request.listHarnessModels.mockResolvedValue([]);
	request.getAgentRateLimits.mockResolvedValue(null);
	request.listExtensions.mockResolvedValue({ enabled: true, extensions: [] });
	request.listHarnessSkills.mockResolvedValue({ scope: "own:", skills: [] });
	request.listRecalledHarnessSteers.mockResolvedValue([]);
});

afterEach(cleanup);

describe("a dev3 Agent task's composer on opening the task", () => {
	it("takes the keyboard once the conversation has loaded, so the first keystroke lands in it", async () => {
		_noteGestureForTests();
		open();
		await waitFor(() => expect(input()).toHaveFocus());
	});

	it("stays put when the task view appears without the user opening it", async () => {
		_noteGestureForTests(performance.now() - ENTRY_GESTURE_MS - 50);
		open();
		await screen.findByRole("textbox", { name: "Message" });
		await act(async () => {});
		expect(input()).not.toHaveFocus();
	});

	it("leaves a waiting ask_user question to the user", async () => {
		answers.conversation = conversation({ questions: { open: [{ id: "q1", toolCallId: "q1", question: "Which database should I set up?", options: ["Postgres", "SQLite"] }], settled: [] } });
		_noteGestureForTests();
		open();
		await screen.findAllByText("Which database should I set up?");
		await act(async () => {});
		expect(input()).not.toHaveFocus();
	});
});
