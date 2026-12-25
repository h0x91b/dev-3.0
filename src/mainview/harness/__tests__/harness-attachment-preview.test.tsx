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
const preview = () => screen.getByTestId("harness-attachment-preview");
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
	it("opens a stored message's image in a popup, steps through its attachments, and Esc closes only it", async () => {
		request.getHarnessConversation.mockResolvedValue(
			conversation({
				messages: [{ id: "u1", role: "user", at: "", text: "look", parts: [{ kind: "text", text: "look" }, { kind: "pasted", index: 0, lines: 2, chars: 40 }], images: [{ index: 0, mimeType: "image/png", width: 1440, height: 900, bytes: 2048 }, { index: 1, mimeType: "image/png" }, { index: 2, mimeType: "image/png" }] }],
			}),
		);
		await renderView();
		const cards = await screen.findAllByTestId("harness-message-image");
		expect(cards[0]).toHaveAttribute("aria-haspopup", "dialog");
		cards[1].focus();
		fireEvent.click(cards[1]);
		const box = await findPreview("Image 2");
		expect(within(box).getByTestId("harness-attachment-preview-position")).toHaveTextContent("3 of 4");
		expect(await within(box).findByTestId("harness-attachment-preview-image")).toHaveAttribute("src", "data:image/png;base64,u11");
		// No dock tab: the old item-tab path is gone.
		expect(screen.queryByRole("tab", { name: /Image/ })).toBeNull();
		fireEvent.keyDown(box, { key: "ArrowLeft" });
		fireEvent.keyDown(box, { key: "ArrowLeft" });
		expect((await findPreview("Pasted text 1"))).toBeInTheDocument();
		// A paste is text, never markup.
		const text = await screen.findByTestId("harness-attachment-preview-text");
		expect(text).toHaveValue("<img src=x onerror=alert(1)>\nsecond line");
		expect(text).toHaveAttribute("readonly");
		expect(text.querySelector("img")).toBeNull();
		fireEvent.click(screen.getByTestId("harness-attachment-preview-next"));
		expect((await findPreview("Image 1"))).toHaveTextContent("1440 × 900 · 2 KB");
		fireEvent.keyDown(preview(), { key: "ArrowRight" });
		fireEvent.keyDown(preview(), { key: "ArrowRight" });
		fireEvent.keyDown(preview(), { key: "ArrowRight" });
		// The last one, which the session lost, says so; the end of the list does not wrap.
		expect((await findPreview("Image 3"))).toBeInTheDocument();
		expect(await screen.findByText("This image is no longer in the conversation.")).toBeInTheDocument();
		expect(screen.getByTestId("harness-attachment-preview-next")).toBeDisabled();
		escape();
		expect(dialog()).toBeNull();
		expect(request.abortHarnessTurn).not.toHaveBeenCalled();
		await waitFor(() => expect(document.activeElement).toBe(cards[1]));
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
			const box = await findPreview("Image 3");
			expect(within(box).getByTestId("harness-attachment-preview-position")).toHaveTextContent("2 of 2");
			expect(await within(box).findByTestId("harness-attachment-preview-image")).toHaveAttribute("src", "data:image/png;base64,run-12");
			escape();
			const images = [0, 1, 2].map((index) => ({ index, mimeType: "image/png" }));
			request.readHarnessMessageImage.mockImplementation(async ({ entryId, index }: { entryId: string; index: number }) => ({ dataUrl: `data:image/png;base64,${entryId}${index}` }));
			request.getHarnessConversation.mockResolvedValue(conversation({ messages: [{ id: "u1", role: "user", at: "", text: "and these\n\nthe review", parts, images }] }));
			push({ runId: "run-1", kind: "turn-ended", outcome: "completed" });
			await waitFor(() => expect(request.readHarnessMessageImage).toHaveBeenCalledTimes(3));
			expect(await rowsOf(2)).toEqual([["Image 1"], ["Image 2", "Image 3"]]);
			fireEvent.click(screen.getByRole("button", { name: "Image 2" }));
			expect(await within(await findPreview("Image 2")).findByTestId("harness-attachment-preview-image")).toHaveAttribute("src", "data:image/png;base64,u11");
			escape();
		});

		it("all show under the last words when fewer were stored than were sent: none is given to the wrong message", async () => {
			request.getHarnessConversation.mockResolvedValue(conversation({ messages: [{ id: "u1", role: "user", at: "", text: "and these", parts, images: [{ index: 0, mimeType: "image/png" }, { index: 1, mimeType: "image/png" }] }] }));
			await renderView();
			expect(await rowsOf(1)).toEqual([["Image 1", "Image 2"]]);
		});
	});

	it("closes with its conversation: another chat or task never shows this one's attachment", async () => {
		request.getHarnessConversation.mockResolvedValue(conversation({ messages: [{ id: "u1", role: "user", at: "", text: "", images: [{ index: 0, mimeType: "image/png" }] }] }));
		const view = render(
			<I18nProvider>
				<HarnessConversationView {...ids} navigate={vi.fn()} />
				<AttachmentPreviewHost />
			</I18nProvider>,
		);
		fireEvent.click(await screen.findByTestId("harness-message-image"));
		await findPreview("Image 1");
		view.rerender(
			<I18nProvider>
				<HarnessConversationView projectId="p1" taskId="t1_chat_c2" navigate={vi.fn()} />
				<AttachmentPreviewHost />
			</I18nProvider>,
		);
		await waitFor(() => expect(dialog()).toBeNull());
	});
});
