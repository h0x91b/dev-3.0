import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type HarnessConversation, type HarnessConversationEvent, MAX_PROMPT_IMAGE_BYTES, MAX_PROMPT_IMAGES } from "../../../shared/harness-conversation";
import HarnessConversationView from "../../components/HarnessConversationView";
import { I18nProvider } from "../../i18n";
import { installImmediateIntersectionObserver } from "../../test-utils/immediate-intersection";
import { HARNESS_EVENT } from "../useHarnessConversation";
import { _resetComposerMemory } from "../HarnessComposer";
import { _resetComposerImages, admitImages } from "../composer-images";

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
	readHarnessImage: vi.fn(async () => ({ dataUrl: null })),
	compactHarnessConversation: vi.fn(),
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
	request.listHarnessSkills.mockResolvedValue({ scope: "own:", skills: [] });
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
		// A card, as mockup C has it: the name, then the pixel size once decoded and the file size.
		const card = trayImages()[0];
		expect(card).toHaveTextContent("shot.png");
		expect(card).toHaveTextContent(`${file.size} B`);
		fireEvent.load(card.querySelector("img") as HTMLImageElement);
		expect(card).toHaveTextContent(`0 × 0 · ${file.size} B`);
		// The 20px remove button reaches 44px wide through an invisible hit area, so it never grows into a pill on a phone.
		const remove = within(card).getByTestId("harness-tray-remove");
		expect(remove.className).toContain("after:-inset-x-3");
		// Above the card it reaches the dot's 6px plus its own 6px: exactly the 12px row gap, never the card in the
		// row above, which a click there would remove instead (review 2707 B1).
		const spacing = (classes: string, prefix: string) => {
			const token = classes.split(" ").find((name) => name.startsWith(prefix));
			return token ? Number(token.slice(prefix.length)) * 4 : Number.NaN;
		};
		const reachAbove = spacing(remove.className, "-top-") + spacing(remove.className, "after:-top-");
		const row = card.closest("ul") as HTMLElement;
		expect(reachAbove).toBeLessThanOrEqual(spacing(row.className, "gap-y-"));
		// On touch the same, in px both ways: rem shrinks on a phone (review 2707 W1'). ::after starts 1px inside the border.
		for (const touch of ["max-sm:", "[@media(pointer:coarse)]:"]) {
			const px = (classes: string, name: string) => {
				const token = classes.split(" ").find((c) => c.startsWith(`${touch}${name}[`));
				return token ? Number(token.slice(`${touch}${name}[`.length, -"px]".length)) : Number.NaN;
			};
			const dot = px(remove.className, "!size-");
			const pastBorder = (name: string) => px(remove.className, `after:-${name}-`) - 1;
			// Strictly under each gap: a card's height is fractional, so an equal reach still covers a pixel row.
			expect(px(remove.className, "-top-") + pastBorder("top")).toBeLessThan(px(row.className, "gap-y-"));
			expect(px(remove.className, "-end-") + pastBorder("end")).toBeLessThan(px(row.className, "gap-x-"));
			expect(dot + pastBorder("start") + pastBorder("end")).toBeGreaterThanOrEqual(44);
			expect(dot + pastBorder("top") + pastBorder("bottom")).toBeGreaterThanOrEqual(44);
		}
		fireEvent.click(send);
		const data = await base64Of(file);
		await waitFor(() => expect(request.sendHarnessMessage).toHaveBeenCalledWith({ ...ids, text: "", images: [{ data, mimeType: "image/png" }] }));
		await waitFor(() => expect(trayImages()).toHaveLength(0));
		push({ runId: "run-1", kind: "turn-started", prompt: "", at: "", images: 1 });
		const shown = await screen.findByTestId("harness-message-image");
		await waitFor(() => expect(shown.querySelector("img")?.getAttribute("src")).toBe(`data:image/png;base64,${data}`));
	});

	it("says which files stayed out and why, instead of dropping them silently", async () => {
		await renderView();
		pick(new File(["<svg/>"], "logo.svg", { type: "image/svg+xml" }), ...Array.from({ length: MAX_PROMPT_IMAGES + 1 }, (_, n) => png(`${n}.png`)));
		await waitFor(() => expect(trayImages()).toHaveLength(MAX_PROMPT_IMAGES));
		const refused = screen.getAllByTestId("harness-tray-refused");
		expect(refused.map((line) => line.dataset.reason)).toEqual(["type", "count"]);
		expect(refused[1]).toHaveTextContent(`at most ${MAX_PROMPT_IMAGES} images`);
		// Removing one clears the notes and frees a place.
		fireEvent.click(screen.getAllByTestId("harness-tray-remove")[0]);
		expect(trayImages()).toHaveLength(MAX_PROMPT_IMAGES - 1);
		expect(screen.queryAllByTestId("harness-tray-refused")).toHaveLength(0);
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
});

describe("attachments, review 2693", () => {
	const storedConversation = () =>
		conversation({
			messages: [
				{ id: "u1", role: "user", at: "", text: "look", images: [{ index: 0, mimeType: "image/png" }, { index: 1, mimeType: "image/png" }] },
				{ id: "a1", role: "assistant", at: "", blocks: [{ kind: "text", text: "seen" }] },
			],
		});

	it("runs no command when the message carries images: /compact with an image is a message (N9, R8)", async () => {
		await renderView();
		fireEvent.change(screen.getByTestId("harness-composer-input"), { target: { value: "/compact" } });
		pick(png());
		await waitFor(() => expect(trayImages()).toHaveLength(1));
		fireEvent.click(screen.getByTestId("harness-send"));
		await waitFor(() => expect(request.sendHarnessMessage).toHaveBeenCalledWith(expect.objectContaining({ text: "/compact" })));
		expect(request.compactHarnessConversation).not.toHaveBeenCalled();
	});

	it("holds an edit's Send until its stored images land, and keeps one attached meanwhile (N5)", async () => {
		request.getHarnessConversation.mockResolvedValue(storedConversation());
		const pending: Array<() => void> = [];
		request.readHarnessMessageImage.mockImplementation(
			({ index }: { index: number }) => new Promise((resolve) => pending.push(() => resolve({ dataUrl: `data:image/png;base64,c3RvcmVk${index}` }))),
		);
		await renderView();
		await screen.findAllByTestId("harness-message-image");
		fireEvent.click(screen.getByTestId("harness-edit-message"));
		const send = screen.getByTestId("harness-send");
		await waitFor(() => expect(send).toBeDisabled());
		pick(png("added.png"));
		await waitFor(() => expect(trayImages()).toHaveLength(1));
		await act(async () => pending.splice(0).forEach((resolve) => resolve()));
		await waitFor(() => expect(trayImages()).toHaveLength(3));
		expect(send).toBeEnabled();
	});

	it("gives a not-run edit back with its images (N5)", async () => {
		request.getHarnessConversation.mockResolvedValue(storedConversation());
		await renderView();
		await screen.findAllByTestId("harness-message-image");
		fireEvent.click(screen.getByTestId("harness-edit-message"));
		await waitFor(() => expect(trayImages()).toHaveLength(2));
		fireEvent.click(screen.getByTestId("harness-send"));
		await waitFor(() => expect(request.editHarnessMessage).toHaveBeenCalled());
		await waitFor(() => expect(screen.queryByTestId("harness-editing")).toBeNull());
		push({ runId: "run-e", kind: "turn-ended", outcome: "aborted", notRun: true });
		await waitFor(() => expect(trayImages()).toHaveLength(2));
	});
});

