import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessConversation } from "../../../shared/harness-conversation";
import HarnessConversationView from "../../components/HarnessConversationView";
import { I18nProvider } from "../../i18n";
import { installImmediateIntersectionObserver } from "../../test-utils/immediate-intersection";
import { pasteTargetKind, requestTerminalPaste, terminalPasteTarget } from "../../terminal-paste-request";
import { _resetComposerMemory } from "../HarnessComposer";

const request = vi.hoisted(() => ({
	getHarnessConversation: vi.fn(),
	listHarnessModels: vi.fn(),
	listHarnessSkills: vi.fn(),
	listExtensions: vi.fn(),
	getHarnessUsage: vi.fn(),
	readHarnessImage: vi.fn(async () => ({ dataUrl: null })),
}));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false }));
const toast = vi.hoisted(() => ({ error: vi.fn(), info: vi.fn(), success: vi.fn() }));
vi.mock("../../toast", () => ({ toast }));

installImmediateIntersectionObserver();

const choice = { accountId: "acc-1", model: { provider: "fake", id: "fake" }, thinkingLevel: null };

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

async function renderView({ hibernated = false } = {}) {
	return renderWith(hibernated);
}

async function renderWith(hibernated: boolean) {
	const view = render(
		<I18nProvider>
			<HarnessConversationView projectId="p1" taskId="t1" navigate={vi.fn()} hibernated={hibernated} />
		</I18nProvider>,
	);
	await screen.findByTestId("harness-composer");
	return Object.assign(screen.getByTestId("harness-composer-input") as HTMLTextAreaElement, { unmountView: view.unmount });
}

const insert = (text: string, taskId = "t1") => act(() => requestTerminalPaste(terminalPasteTarget("p1", taskId), text));

beforeEach(() => {
	vi.clearAllMocks();
	_resetComposerMemory();
	request.getHarnessConversation.mockResolvedValue(conversation());
	request.listHarnessModels.mockResolvedValue([{ provider: "fake", id: "fake", name: "Fake" }]);
	request.listHarnessSkills.mockResolvedValue({ scope: "own:", skills: [] });
	request.listExtensions.mockResolvedValue({ enabled: true, extensions: [] });
	request.getHarnessUsage.mockResolvedValue({ tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextTokens: null, model: null, costUsd: null, subscription: false, replies: 0 });
});

describe("the file explorer's Insert path on a dev3 chat", () => {
	it("types the path at the caret, spaced from the word before it, and focuses the box", async () => {
		const input = await renderView();
		fireEvent.change(input, { target: { value: "look at please" } });
		input.setSelectionRange(7, 7);
		insert("src/app.ts ");
		expect(input.value).toBe("look at src/app.ts please");
		input.setSelectionRange(input.value.length, input.value.length);
		insert("README.md ");
		expect(input.value).toBe("look at src/app.ts please README.md ");
		await waitFor(() => expect(document.activeElement).toBe(input));
	});

	it("marks its task as a message target while mounted, so the file menu says where the path goes", async () => {
		const input = await renderView();
		expect(pasteTargetKind("t1")).toBe("message");
		expect(pasteTargetKind("t2")).toBeNull();
		input.unmountView();
		expect(pasteTargetKind("t1")).toBeNull();
	});

	it("leaves its task with no paste target while the conversation is still loading", async () => {
		request.getHarnessConversation.mockReturnValue(new Promise(() => {}));
		render(
			<I18nProvider>
				<HarnessConversationView projectId="p1" taskId="t1" navigate={vi.fn()} />
			</I18nProvider>,
		);
		await act(async () => {});
		expect(screen.queryByTestId("harness-composer")).toBeNull();
		expect(pasteTargetKind("t1")).toBeNull();
	});

	it("ignores a path meant for another task, and says why one sent while the task is hibernated does not land", async () => {
		const input = await renderView({ hibernated: true });
		insert("src/other.ts ", "t2");
		expect(toast.info).not.toHaveBeenCalled();
		insert("src/app.ts ");
		expect(input.value).toBe("");
		expect(toast.info).toHaveBeenCalledWith("Wake the task to add a path to the message");
	});

	it("does not ask to wake an awake task whose box takes no text for another reason", async () => {
		request.getHarnessConversation.mockResolvedValue(conversation({ newerVersion: true }));
		const input = await renderView();
		insert("src/app.ts ");
		expect(input.value).toBe("");
		expect(toast.info).toHaveBeenCalledWith("Can't add a path to the message right now");
	});
});
