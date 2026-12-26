import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessConversation, HarnessConversationEvent } from "../../../shared/harness-conversation";
import HarnessConversationView from "../../components/HarnessConversationView";
import { I18nProvider } from "../../i18n";
import { installImmediateIntersectionObserver } from "../../test-utils/immediate-intersection";
import { HARNESS_EVENT } from "../useHarnessConversation";
import { _resetComposerMemory } from "../HarnessComposer";
import { _resetComposerImages } from "../composer-images";
import { _resetComposerPastes } from "../composer-pastes";
import { AttachmentPreviewHost, closeAttachmentPreview } from "../AttachmentPreview";

const request = vi.hoisted(() => ({
	getAgentRateLimits: async () => null,
	getHarnessConversation: vi.fn(),
	sendHarnessMessage: vi.fn(),
	steerHarnessMessage: vi.fn(),
	abortHarnessTurn: vi.fn(),
	listHarnessModels: vi.fn(),
	listHarnessSkills: vi.fn(),
	listExtensions: vi.fn(),
	getHarnessUsage: vi.fn(),
	readHarnessMessageImage: vi.fn(),
	readHarnessPastedText: vi.fn(),
	readHarnessPendingAttachment: vi.fn(),
	keepHarnessMedia: vi.fn(),
	readHarnessImage: vi.fn(async () => ({ dataUrl: null })),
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
		composer: { account: { id: "acc-1", label: "Work", signedIn: true, status: "ready" }, choice },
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
			<AttachmentPreviewHost />
		</I18nProvider>,
	);
	await screen.findByTestId("harness-composer");
}

const dialog = () => screen.queryByTestId("harness-attachment-preview");
const findPreview = async (label: string) => {
	const el = await screen.findByTestId("harness-attachment-preview");
	await waitFor(() => expect(el).toHaveAttribute("aria-label", expect.stringContaining(label)));
	return el;
};
const escape = () => fireEvent.keyDown(window, { key: "Escape" });

beforeEach(() => {
	vi.clearAllMocks();
	closeAttachmentPreview();
	_resetComposerMemory();
	_resetComposerImages();
	_resetComposerPastes();
	request.getHarnessConversation.mockResolvedValue(conversation());
	request.keepHarnessMedia.mockResolvedValue({ task: {}, ids: [null, null] });
	request.listHarnessModels.mockResolvedValue([{ provider: "fake", id: "fake-vision", name: "Fake Vision", images: true }]);
	request.listHarnessSkills.mockResolvedValue({ scope: "own:", skills: [] });
	request.listExtensions.mockResolvedValue({ enabled: true, extensions: [] });
	request.getHarnessUsage.mockResolvedValue({ tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextTokens: null, model: null, costUsd: null, subscription: false, replies: 0 });
	request.readHarnessMessageImage.mockImplementation(async ({ entryId, index }: { entryId: string; index: number }) => ({ dataUrl: index === 2 ? null : `data:image/png;base64,${entryId}${index}` }));
	request.readHarnessPastedText.mockImplementation(async () => ({ text: "<img src=x onerror=alert(1)>\nsecond line" }));
	request.readHarnessPendingAttachment.mockImplementation(async ({ source, kind, index }: { source: { inbox?: string; run?: string }; kind: string; index: number }) => ({
		value: kind === "image" ? `data:image/png;base64,${source.inbox ?? source.run}${index}` : `pending paste ${index}`,
	}));
});

describe("the attachment preview", () => {
	it("opens a sent image in the task's Media with the row's other images, and a pasted text here", async () => {
		request.getHarnessConversation.mockResolvedValue(
			conversation({
				messages: [{ id: "u1", role: "user", at: "", text: "look", parts: [{ kind: "text", text: "look" }, { kind: "pasted", index: 0, lines: 2, chars: 40 }], images: [{ index: 0, mimeType: "image/png" }, { index: 1, mimeType: "image/png" }] }],
			}),
		);
		request.keepHarnessMedia.mockResolvedValue({ task: { id: "t1", sharedImages: [{ id: "m1", createdAt: 1 }, { id: "m2", createdAt: 2 }] }, ids: ["m1", "m2"] });
		const opened = vi.fn();
		window.addEventListener("dev3:openImageViewer", opened);
		await renderView();
		const cards = await screen.findAllByTestId("harness-message-image");
		expect(request.keepHarnessMedia).not.toHaveBeenCalled();
		fireEvent.click(cards[1]);
		await waitFor(() => expect(opened).toHaveBeenCalledTimes(1));
		window.removeEventListener("dev3:openImageViewer", opened);
		expect(request.keepHarnessMedia.mock.calls[0][0].items).toMatchObject([0, 1].map((index) => ({ image: { of: "message", entryId: "u1", index } })));
		expect(opened.mock.calls[0][0].detail).toMatchObject({ index: 1, from: { mediaIds: ["m1", "m2"] } });
		expect(dialog()).toBeNull();
		const paste = screen.getByTestId("harness-message-paste");
		paste.focus();
		fireEvent.click(paste);
		await findPreview("Pasted text 1");
		// A paste is text, never markup.
		const text = await screen.findByTestId("harness-attachment-preview-text");
		expect(text).toHaveValue("<img src=x onerror=alert(1)>\nsecond line");
		expect(text).toHaveAttribute("readonly");
		escape();
		expect(dialog()).toBeNull();
		expect(request.abortHarnessTurn).not.toHaveBeenCalled();
		await waitFor(() => expect(document.activeElement).toBe(paste));
	});

	describe("images of several messages that went as one turn", () => {
		const peer = { kind: "agent-message" as const, from: { kind: "task" as const, ref: "<seq:2>" }, subject: "review ready", body: "the review" };
		const parts = [{ kind: "text" as const, text: "", images: 1 }, { kind: "text" as const, text: "and these", images: 2 }, peer];
		const rowsOf = async (count: number) => {
			await waitFor(() => expect(screen.getAllByTestId("harness-user-message")).toHaveLength(count));
			return screen.getAllByTestId("harness-user-message").map((row) => within(row).queryAllByTestId("harness-message-image").map((card) => card.getAttribute("aria-label")));
		};

		it("sit under the message they came on, live and stored, and each opens its own", async () => {
			await renderView();
			push({ runId: "run-1", kind: "turn-started", prompt: "and these\n\nthe review", at: "", parts, images: 3 });
			expect(await rowsOf(2)).toEqual([["Image 1"], ["Image 2", "Image 3"]]);
			fireEvent.click(screen.getByRole("button", { name: "Image 3" }));
			const asked = () => request.keepHarnessMedia.mock.lastCall![0].items.map((item: { image: unknown }) => item.image);
			await waitFor(() => expect(asked()).toEqual([1, 2].map((index) => ({ of: "pending", source: { run: "run-1" }, index }))));
			const images = [0, 1, 2].map((index) => ({ index, mimeType: "image/png" }));
			request.readHarnessMessageImage.mockImplementation(async ({ entryId, index }: { entryId: string; index: number }) => ({ dataUrl: `data:image/png;base64,${entryId}${index}` }));
			request.getHarnessConversation.mockResolvedValue(conversation({ messages: [{ id: "u1", role: "user", at: "", text: "and these\n\nthe review", parts, images }] }));
			push({ runId: "run-1", kind: "turn-ended", outcome: "completed" });
			await waitFor(() => expect(request.readHarnessMessageImage).toHaveBeenCalledTimes(3));
			expect(await rowsOf(2)).toEqual([["Image 1"], ["Image 2", "Image 3"]]);
			fireEvent.click(screen.getByRole("button", { name: "Image 2" }));
			await waitFor(() => expect(asked()).toEqual([1, 2].map((index) => ({ of: "message", entryId: "u1", index }))));
		});

		it("all show under the last words when fewer were stored than were sent: none is given to the wrong message", async () => {
			request.getHarnessConversation.mockResolvedValue(conversation({ messages: [{ id: "u1", role: "user", at: "", text: "and these", parts, images: [{ index: 0, mimeType: "image/png" }, { index: 1, mimeType: "image/png" }] }] }));
			await renderView();
			expect(await rowsOf(1)).toEqual([["Image 1", "Image 2"]]);
		});
	});

	it("closes with its conversation: another chat or task never shows this one's attachment", async () => {
		request.getHarnessConversation.mockResolvedValue(conversation({ messages: [{ id: "u1", role: "user", at: "", text: "", parts: [{ kind: "pasted", index: 0, lines: 2, chars: 40 }] }] }));
		const view = render(
			<I18nProvider>
				<HarnessConversationView {...ids} navigate={vi.fn()} />
				<AttachmentPreviewHost />
			</I18nProvider>,
		);
		fireEvent.click(await screen.findByTestId("harness-message-paste"));
		await findPreview("Pasted text 1");
		view.rerender(
			<I18nProvider>
				<HarnessConversationView projectId="p1" taskId="t1_chat_c2" navigate={vi.fn()} />
				<AttachmentPreviewHost />
			</I18nProvider>,
		);
		await waitFor(() => expect(dialog()).toBeNull());
	});
});
