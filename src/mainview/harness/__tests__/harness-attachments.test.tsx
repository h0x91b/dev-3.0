import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type HarnessConversation, type HarnessConversationEvent, MAX_PROMPT_IMAGE_BYTES, MAX_PROMPT_IMAGES } from "../../../shared/harness-conversation";
import HarnessConversationView from "../../components/HarnessConversationView";
import { I18nProvider } from "../../i18n";
import { installImmediateIntersectionObserver } from "../../test-utils/immediate-intersection";
import { HARNESS_EVENT } from "../useHarnessConversation";
import { _resetComposerMemory } from "../HarnessComposer";
import { _resetComposerImages, admitImages, base64Bytes } from "../composer-images";

const request = vi.hoisted(() => ({
	getHarnessConversation: vi.fn(),
	sendHarnessMessage: vi.fn(),
	editHarnessMessage: vi.fn(),
	abortHarnessTurn: vi.fn(),
	listHarnessModels: vi.fn(),
	listHarnessSkills: vi.fn(),
	listExtensions: vi.fn(),
	getHarnessUsage: vi.fn(),
	readHarnessMessageImage: vi.fn(),
	readHarnessImage: vi.fn(async () => ({ dataUrl: null })),
}));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false }));
vi.mock("../../toast", () => ({ toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() } }));

installImmediateIntersectionObserver();

const ids = { projectId: "p1", taskId: "t1" };
const choice = { accountId: "acc-1", model: { provider: "fake", id: "fake-vision" }, thinkingLevel: null };
const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function conversation(over: Partial<HarnessConversation> = {}): HarnessConversation {
	return {
		messages: [],
		truncated: false,
		runningRunId: null,
		runningMessage: null,
		runStarts: {},
		interrupted: false,
		newerVersion: false,
		queued: 0,
		question: null,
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

const png = (name = "shot.png", size = 16) => new File([new Uint8Array([...PNG_HEAD, ...new Array(size).fill(1)])], name, { type: "image/png" });
const base64Of = (file: File) => file.arrayBuffer().then((buffer) => Buffer.from(buffer).toString("base64"));

async function renderView() {
	render(
		<I18nProvider>
			<HarnessConversationView {...ids} navigate={vi.fn()} />
		</I18nProvider>,
	);
	await screen.findByTestId("harness-composer");
}

function pick(...files: File[]) {
	fireEvent.change(screen.getByTestId("harness-attach-input"), { target: { files } });
}

const trayImages = () => screen.queryAllByTestId("harness-tray-image");

beforeEach(() => {
	vi.clearAllMocks();
	_resetComposerMemory();
	_resetComposerImages();
	request.getHarnessConversation.mockResolvedValue(conversation());
	request.sendHarnessMessage.mockResolvedValue({ runId: "run-1" });
	request.editHarnessMessage.mockResolvedValue({ runId: "run-e" });
	request.listHarnessModels.mockResolvedValue([{ provider: "fake", id: "fake-vision", name: "Fake Vision", images: true }]);
	request.listHarnessSkills.mockResolvedValue([]);
	request.listExtensions.mockResolvedValue({ enabled: true, extensions: [] });
	request.getHarnessUsage.mockResolvedValue({ tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextTokens: null, model: null, costUsd: null, subscription: false, replies: 0 });
	request.readHarnessMessageImage.mockImplementation(async ({ index }: { index: number }) => ({ dataUrl: `data:image/png;base64,c3RvcmVk${index}` }));
});

describe("admitImages", () => {
	it("admits files in order up to each limit and names every limit a file hit once", () => {
		const big = { type: "image/png", size: MAX_PROMPT_IMAGE_BYTES };
		const result = admitImages([{ bytes: 10 }], [{ type: "image/svg+xml", size: 1 }, big, { type: "image/png", size: MAX_PROMPT_IMAGE_BYTES + 1 }, big, big, big, { type: "image/jpeg", size: 1 }]);
		// 10 + 4 × 4 MB passes 16 MB on the fourth big one; the small JPEG still fits.
		expect(result.admitted).toEqual([1, 3, 4, 6]);
		expect(result.refused).toEqual(["type", "size", "total"]);
		expect(admitImages(Array.from({ length: MAX_PROMPT_IMAGES }, () => ({ bytes: 1 })), [{ type: "image/png", size: 1 }]).refused).toEqual(["count"]);
	});

	it("counts base64 as the bytes it decodes to", () => {
		expect(base64Bytes(Buffer.from("hello").toString("base64"))).toBe(5);
		expect(base64Bytes(Buffer.from("hell").toString("base64"))).toBe(4);
	});
});

describe("attaching images to a message (A1)", () => {
	it("attaches a picked image, sends it with no words, empties the tray and shows it on the running prompt", async () => {
		await renderView();
		const file = png();
		const send = screen.getByTestId("harness-send");
		expect(send).toBeDisabled();
		pick(file);
		await waitFor(() => expect(trayImages()).toHaveLength(1));
		expect(send).toBeEnabled();
		fireEvent.click(send);
		const data = await base64Of(file);
		await waitFor(() => expect(request.sendHarnessMessage).toHaveBeenCalledWith({ ...ids, text: "", images: [{ data, mimeType: "image/png" }] }));
		await waitFor(() => expect(trayImages()).toHaveLength(0));
		push({ runId: "run-1", kind: "turn-started", prompt: "", at: "", images: 1 });
		const shown = await screen.findByTestId("harness-message-images");
		expect(within(shown).getByRole("img").getAttribute("src")).toBe(`data:image/png;base64,${data}`);
	});

	it("says which files stayed out and why, instead of dropping them silently", async () => {
		await renderView();
		pick(new File(["<svg/>"], "logo.svg", { type: "image/svg+xml" }), ...Array.from({ length: MAX_PROMPT_IMAGES + 1 }, (_, n) => png(`${n}.png`)));
		await waitFor(() => expect(trayImages()).toHaveLength(MAX_PROMPT_IMAGES));
		const refused = screen.getAllByTestId("harness-image-refused");
		expect(refused.map((line) => line.dataset.reason)).toEqual(["type", "count"]);
		expect(refused[1]).toHaveTextContent(`at most ${MAX_PROMPT_IMAGES} images`);
		// Removing one clears the notes and frees a place.
		fireEvent.click(screen.getAllByTestId("harness-tray-remove")[0]);
		expect(trayImages()).toHaveLength(MAX_PROMPT_IMAGES - 1);
		expect(screen.queryAllByTestId("harness-image-refused")).toHaveLength(0);
	});

	it("warns before send when the chosen model cannot see images", async () => {
		request.listHarnessModels.mockResolvedValue([{ provider: "fake", id: "fake-vision", name: "Fake Text Only" }]);
		await renderView();
		pick(png());
		expect(await screen.findByTestId("harness-images-blind")).toHaveTextContent("Fake Text Only can't see images");
	});

	it("says nothing about a model that sees images", async () => {
		await renderView();
		pick(png());
		await waitFor(() => expect(trayImages()).toHaveLength(1));
		await waitFor(() => expect(request.listHarnessModels).toHaveBeenCalled());
		expect(screen.queryByTestId("harness-images-blind")).toBeNull();
	});

	it("attaches a pasted image and leaves a plain text paste alone", async () => {
		await renderView();
		const box = screen.getByTestId("harness-composer-input");
		const text = fireEvent.paste(box, { clipboardData: { files: [], types: ["text/plain"], getData: () => "words" } });
		expect(text).toBe(true);
		const image = fireEvent.paste(box, { clipboardData: { files: [png()], types: ["Files"] } });
		// A bare image paste is the composer's: the box itself pastes nothing.
		expect(image).toBe(false);
		await waitFor(() => expect(trayImages()).toHaveLength(1));
		// An image with a caption (copied from a page, or a file's name): the text still pastes.
		const captioned = fireEvent.paste(box, { clipboardData: { files: [png()], types: ["Files", "text/plain"] } });
		expect(captioned).toBe(true);
		await waitFor(() => expect(trayImages()).toHaveLength(2));
	});

	it("takes images dropped anywhere on the conversation into the tray, never letting the page open them", async () => {
		await renderView();
		const view = screen.getByTestId("harness-conversation-view");
		const transfer = { types: ["Files"], files: [png()] };
		expect(fireEvent.dragOver(view, { dataTransfer: transfer })).toBe(false);
		expect(fireEvent.drop(view, { dataTransfer: transfer })).toBe(false);
		await waitFor(() => expect(trayImages()).toHaveLength(1));
		const composer = screen.getByTestId("harness-composer");
		fireEvent.dragOver(composer, { dataTransfer: transfer });
		expect(screen.getByTestId("harness-composer-box").dataset.dragging).toBeDefined();
		expect(fireEvent.drop(composer, { dataTransfer: { types: ["Files"], files: [png("b.png")] } })).toBe(false);
		await waitFor(() => expect(trayImages()).toHaveLength(2));
		// A drag of text is none of the composer's business.
		expect(fireEvent.drop(view, { dataTransfer: { types: ["text/plain"], files: [] } })).toBe(true);
	});

	it("shows a stored message's images, and an edit takes them back into the tray and sends them again", async () => {
		request.getHarnessConversation.mockResolvedValue(
			conversation({
				messages: [
					{ id: "u1", role: "user", at: "", text: "look", images: [{ index: 0, mimeType: "image/png" }, { index: 1, mimeType: "image/png" }] },
					{ id: "a1", role: "assistant", at: "", blocks: [{ kind: "text", text: "seen" }] },
				],
			}),
		);
		await renderView();
		const thumbs = await screen.findAllByTestId("harness-message-image");
		expect(thumbs).toHaveLength(2);
		await waitFor(() => expect(thumbs[1].querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,c3RvcmVk1"));
		expect(request.readHarnessMessageImage).toHaveBeenCalledWith({ ...ids, entryId: "u1", index: 1 });
		fireEvent.click(screen.getByTestId("harness-edit-message"));
		await waitFor(() => expect(trayImages()).toHaveLength(2));
		fireEvent.click(screen.getAllByTestId("harness-tray-remove")[0]);
		fireEvent.click(screen.getByTestId("harness-send"));
		await waitFor(() => expect(request.editHarnessMessage).toHaveBeenCalledWith({ ...ids, entryId: "u1", text: "look", images: [{ data: "c3RvcmVk1", mimeType: "image/png" }] }));
	});

	it("keeps an image message out of an answered question's card", async () => {
		request.getHarnessConversation.mockResolvedValue(
			conversation({
				messages: [
					{ id: "a1", role: "assistant", at: "", blocks: [{ kind: "tool", id: "q1", name: "ask_user", args: { question: "Which one?", options: ["A", "B"] }, result: { text: "asked", isError: false } }] },
					{ id: "u1", role: "user", at: "", text: "this", images: [{ index: 0, mimeType: "image/png" }] },
				],
			}),
		);
		await renderView();
		expect(await screen.findAllByTestId("harness-message-image")).toHaveLength(1);
		expect(screen.getByTestId("harness-user-message")).toHaveTextContent("this");
	});
});
