import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type HarnessConversation, PASTE_CHIP_MIN_LINES } from "../../../shared/harness-conversation";
import { harnessConversationKey } from "../../../shared/harness-chats";
import HarnessConversationView from "../../components/HarnessConversationView";
import { I18nProvider } from "../../i18n";
import { installImmediateIntersectionObserver } from "../../test-utils/immediate-intersection";
import { _resetComposerMemory } from "../HarnessComposer";
import { _resetComposerImages } from "../composer-images";
import { _resetComposerPastes } from "../composer-pastes";
import { CHAT_DRAFT_STORAGE_PREFIX, hasUnsentDraft, onUnsentDraftsChanged, unsentDraftSpots } from "../unsent-drafts";
import { msSinceTyping, resetUserInputActivity } from "../../user-input-activity";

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
	readHarnessMessageImage: vi.fn(),
	readHarnessPastedText: vi.fn(),
	readHarnessImage: vi.fn(async () => ({ dataUrl: null })),
	compactHarnessConversation: vi.fn(),
	setHarnessModel: vi.fn(),
}));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false }));
vi.mock("../../toast", () => ({ toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() } }));

installImmediateIntersectionObserver();

const ids = { projectId: "p1", taskId: "t1" };
const choice = { accountId: "acc-1", model: { provider: "fake", id: "fake-vision" }, thinkingLevel: null };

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

async function renderView(taskId = ids.taskId) {
	const view = render(
		<I18nProvider>
			<HarnessConversationView projectId={ids.projectId} taskId={taskId} navigate={vi.fn()} />
		</I18nProvider>,
	);
	await screen.findByTestId("harness-composer");
	return view;
}

const lines = (n: number) => Array.from({ length: n }, (_, index) => `line ${index + 1}`).join("\n");
const input = () => screen.getByTestId("harness-composer-input") as HTMLTextAreaElement;
const type = (value: string) => fireEvent.change(input(), { target: { value } });
const paste = (text: string) => fireEvent.paste(input(), { clipboardData: { files: [], types: ["text/plain"], getData: (kind: string) => (kind === "text/plain" ? text : "") } });
const spots = () => unsentDraftSpots().map(({ chatKey, kind, projectId }) => `${kind} ${chatKey} ${projectId ?? "?"}`);

beforeEach(() => {
	vi.clearAllMocks();
	_resetComposerMemory();
	_resetComposerImages();
	_resetComposerPastes();
	sessionStorage.clear();
	resetUserInputActivity();
	request.getHarnessConversation.mockResolvedValue(conversation());
	request.sendHarnessMessage.mockResolvedValue({ runId: "run-1" });
	request.listHarnessModels.mockResolvedValue([{ provider: "fake", id: "fake-vision", name: "Fake Vision", images: true }]);
	request.listHarnessSkills.mockResolvedValue({ scope: "own:", skills: [] });
	request.listExtensions.mockResolvedValue({ enabled: true, extensions: [] });
	request.getHarnessUsage.mockResolvedValue({ tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextTokens: null, model: null, costUsd: null, subscription: false, replies: 0 });
});

describe("unsent chat drafts this page reports (the restart waits for them)", () => {
	it("the main chat's typed text counts, with its project, and stops counting once sent", async () => {
		await renderView();
		expect(hasUnsentDraft()).toBe(false);
		type("half a thought");
		expect(spots()).toEqual(["text t1 p1"]);
		fireEvent.keyDown(input(), { key: "Enter", code: "Enter" });
		await waitFor(() => expect(request.sendHarnessMessage).toHaveBeenCalledOnce());
		await waitFor(() => expect(hasUnsentDraft()).toBe(false));
	});

	it("whitespace is no draft; attachments with no text are one", async () => {
		await renderView();
		type("   \n ");
		expect(hasUnsentDraft()).toBe(false);
		type("");
		expect(paste(lines(PASTE_CHIP_MIN_LINES))).toBe(false); // a chip, not text in the box
		expect(input().value).toBe("");
		expect(spots()).toEqual(["attachments t1 p1"]);
	});

	it("a chat switched away from keeps counting, and so does the one switched to", async () => {
		const view = await renderView();
		type("for t1");
		view.rerender(
			<I18nProvider>
				<HarnessConversationView projectId={ids.projectId} taskId="t2" navigate={vi.fn()} />
			</I18nProvider>,
		);
		await waitFor(() => expect(input().value).toBe(""));
		type("for t2");
		expect(spots()).toEqual(["text t1 p1", "text t2 p1"]);
	});

	it("a Ctrl+S stash counts as unsent, and so does an added chat's draft restored from this window's storage", async () => {
		await renderView();
		type("set aside");
		fireEvent.keyDown(input(), { key: "s", code: "KeyS", ctrlKey: true });
		expect(input().value).toBe("");
		expect(spots()).toEqual(["stash t1 p1"]);

		const added = harnessConversationKey("t9", "side");
		sessionStorage.setItem(`${CHAT_DRAFT_STORAGE_PREFIX}${added}`, "from before the reload");
		expect(spots()).toEqual(["stash t1 p1", `text ${added} ?`]);
	});

	it("a draft change tells the heartbeat at once and counts as input, so an agreement to lose drafts never covers it", async () => {
		await renderView();
		const changed = vi.fn();
		const stop = onUnsentDraftsChanged(changed);
		expect(msSinceTyping(Date.now())).toBeNull();
		type("x");
		expect(changed).toHaveBeenCalled();
		expect(msSinceTyping(Date.now())).toBeLessThan(1_000);
		stop();
	});
});
