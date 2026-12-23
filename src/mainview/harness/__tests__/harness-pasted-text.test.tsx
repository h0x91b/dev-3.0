import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type HarnessConversation, type HarnessConversationEvent, MAX_MESSAGE_CHARS, MAX_PROMPT_IMAGES, MAX_PROMPT_PASTES, PASTE_CHIP_MIN_CHARS, PASTE_CHIP_MIN_LINES } from "../../../shared/harness-conversation";
import HarnessConversationView from "../../components/HarnessConversationView";
import { I18nProvider } from "../../i18n";
import { installImmediateIntersectionObserver } from "../../test-utils/immediate-intersection";
import { HARNESS_EVENT } from "../useHarnessConversation";
import { _resetComposerMemory, MAX_DRAFT_ATTACHMENT_BYTES, rememberAttachmentDraft } from "../HarnessComposer";
import { _resetComposerImages } from "../composer-images";
import { _resetComposerPastes, trayPaste } from "../composer-pastes";

const request = vi.hoisted(() => ({
	getAgentRateLimits: async () => null,
	getHarnessConversation: vi.fn(),
	sendHarnessMessage: vi.fn(),
	editHarnessMessage: vi.fn(),
	abortHarnessTurn: vi.fn(),
	listHarnessModels: vi.fn(),
	listHarnessMcpServers: vi.fn(async (): Promise<unknown> => ({ servers: [], baseEnv: [] })),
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
const PNG = "iVBORw0KGgoAAAAN";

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
/** Pastes text into the box; true when the box itself took it (a short paste), false when the composer did. */
const paste = (text: string) => fireEvent.paste(screen.getByTestId("harness-composer-input"), { clipboardData: { files: [], types: ["text/plain"], getData: (type: string) => (type === "text/plain" ? text : "") } });
const chips = () => screen.queryAllByTestId("harness-tray-paste");
const refusals = () => screen.queryAllByTestId("harness-tray-refused").map((line) => line.dataset.reason);

beforeEach(() => {
	vi.clearAllMocks();
	_resetComposerMemory();
	_resetComposerImages();
	_resetComposerPastes();
	request.getHarnessConversation.mockResolvedValue(conversation());
	request.sendHarnessMessage.mockResolvedValue({ runId: "run-1" });
	request.editHarnessMessage.mockResolvedValue({ runId: "run-e" });
	request.listHarnessModels.mockResolvedValue([{ provider: "fake", id: "fake-vision", name: "Fake Vision", images: true }]);
	request.listHarnessSkills.mockResolvedValue({ scope: "own:", skills: [] });
	request.listExtensions.mockResolvedValue({ enabled: true, extensions: [] });
	request.getHarnessUsage.mockResolvedValue({ tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextTokens: null, model: null, costUsd: null, subscription: false, replies: 0 });
	request.readHarnessMessageImage.mockImplementation(async ({ index }: { index: number }) => ({ dataUrl: `data:image/png;base64,${PNG}${index}` }));
	request.readHarnessPastedText.mockImplementation(async ({ index }: { index: number }) => ({ text: `stored paste ${index}\n${lines(PASTE_CHIP_MIN_LINES)}` }));
});

describe("pasted text chips in the composer (A2)", () => {
	it("turns a paste of 20 lines or 2,000 characters into a chip, and leaves a shorter one to the box", async () => {
		await renderView();
		expect(paste(lines(PASTE_CHIP_MIN_LINES - 1))).toBe(true);
		expect(paste("x".repeat(PASTE_CHIP_MIN_CHARS - 1))).toBe(true);
		expect(chips()).toHaveLength(0);
		expect(paste(lines(PASTE_CHIP_MIN_LINES))).toBe(false);
		expect(paste("y".repeat(PASTE_CHIP_MIN_CHARS))).toBe(false);
		expect(chips().map((chip) => chip.textContent)).toEqual([`Pasted text 1${PASTE_CHIP_MIN_LINES} lines · Edit`, "Pasted text 22,000 characters · Edit"]);
	});

	it("sends the pastes' raw text beside the typed words, as a message even when the words are a command, and empties the tray", async () => {
		await renderView();
		fireEvent.change(screen.getByTestId("harness-composer-input"), { target: { value: "/compact" } });
		paste(lines(25).replaceAll("\n", "\r\n"));
		fireEvent.click(screen.getByTestId("harness-send"));
		// One newline convention: the chip counts lines, and the host fences the text, as the user sees it.
		await waitFor(() => expect(request.sendHarnessMessage).toHaveBeenCalledWith({ ...ids, text: "/compact", pastes: [lines(25)] }));
		expect(request.compactHarnessConversation).not.toHaveBeenCalled();
		await waitFor(() => expect(chips()).toHaveLength(0));
	});

	it("a Send refused by an app restart under way is queued, not lost: the composer empties with no error", async () => {
		request.sendHarnessMessage.mockResolvedValue({ queued: "q-1" });
		await renderView();
		fireEvent.change(screen.getByTestId("harness-composer-input"), { target: { value: "after the update" } });
		paste(lines(25));
		fireEvent.click(screen.getByTestId("harness-send"));
		await waitFor(() => expect(request.sendHarnessMessage).toHaveBeenCalledWith({ ...ids, text: "after the update", pastes: [lines(25)] }));
		await waitFor(() => expect(screen.getByTestId("harness-composer-input")).toHaveValue(""));
		expect(chips()).toHaveLength(0);
		expect(screen.queryByText(/Not sent:/)).not.toBeInTheDocument();
	});

	it("sends a paste with no words, and removes a chip with its ✕", async () => {
		await renderView();
		const send = screen.getByTestId("harness-send");
		expect(send).toBeDisabled();
		paste(lines(30));
		paste(lines(40));
		expect(send).toBeEnabled();
		fireEvent.click(within(chips()[0]).getByTestId("harness-tray-remove"));
		expect(chips()).toHaveLength(1);
		fireEvent.click(send);
		await waitFor(() => expect(request.sendHarnessMessage).toHaveBeenCalledWith({ ...ids, text: "", pastes: [lines(40)] }));
	});

	it("names the limit a paste hits instead of dropping it silently", async () => {
		await renderView();
		for (let n = 0; n < MAX_PROMPT_PASTES; n++) paste(lines(20 + n));
		expect(paste(lines(99))).toBe(false);
		expect(chips()).toHaveLength(MAX_PROMPT_PASTES);
		expect(refusals()).toEqual(["pasteCount"]);
		expect(screen.getByTestId("harness-tray-refused")).toHaveTextContent(`at most ${MAX_PROMPT_PASTES} pasted texts`);
		fireEvent.click(screen.getAllByTestId("harness-tray-remove")[0]);
		expect(refusals()).toEqual([]);
		expect(paste("z".repeat(MAX_MESSAGE_CHARS))).toBe(false);
		expect(refusals()).toEqual(["pasteTotal"]);
	});

	it("counts the typed words and each paste's header and fence, as the host does (review 2701 W1, W3)", async () => {
		await renderView();
		const box = screen.getByTestId("harness-composer-input");
		// Typed, the separator and the raw paste are exactly the limit; the paste's header and fence take it past.
		fireEvent.change(box, { target: { value: "a".repeat(MAX_MESSAGE_CHARS - PASTE_CHIP_MIN_CHARS - "\n\n".length) } });
		expect(paste("z".repeat(PASTE_CHIP_MIN_CHARS))).toBe(false);
		expect(chips()).toHaveLength(0);
		expect(refusals()).toEqual(["pasteTotal"]);
		// Words typed after a paste count too: Send waits, and the tray says why.
		fireEvent.change(box, { target: { value: "" } });
		paste("z".repeat(PASTE_CHIP_MIN_CHARS));
		expect(chips()).toHaveLength(1);
		fireEvent.change(box, { target: { value: "a".repeat(MAX_MESSAGE_CHARS - PASTE_CHIP_MIN_CHARS) } });
		expect(screen.getByTestId("harness-send")).toBeDisabled();
		expect(refusals()).toContain("messageTotal");
		fireEvent.change(box, { target: { value: "short" } });
		expect(screen.getByTestId("harness-send")).toBeEnabled();
		expect(refusals()).not.toContain("messageTotal");
	});

	it("holds Send for a draft past 80% of the model's context, naming both, and lets it go on a model that holds it", async () => {
		request.listHarnessModels.mockResolvedValue([
			{ provider: "fake", id: "fake-vision", name: "Fake Vision", images: true, contextWindow: 16_000 },
			{ provider: "fake", id: "fake-big", name: "Fake Big", contextWindow: 1_000_000 },
		]);
		request.setHarnessModel.mockResolvedValue({ account: { id: "acc-1", label: "Work", email: null, signedIn: true, status: "ready" }, choice: { ...choice, model: { provider: "fake", id: "fake-big" } } });
		await renderView();
		await waitFor(() => expect(screen.getByTestId("harness-settings-chip")).toHaveTextContent("Fake Vision"));
		// Typed alone: 14k tokens is under the 16k window but past the 12.8k one message may take (review 2718 W1, N7).
		const box = screen.getByTestId("harness-composer-input");
		fireEvent.change(box, { target: { value: "y".repeat(56_000) } });
		expect(screen.getByTestId("harness-send")).toBeDisabled();
		expect(screen.getByTestId("harness-tray-refused")).toHaveTextContent(
			"This message is about 14k tokens; Fake Vision takes up to 12k in one message (80% of its 16k window, to leave room for the answer). Pick a model with a larger context, or shorten the message.",
		);
		fireEvent.change(box, { target: { value: "" } });
		paste("z".repeat(80_000));
		expect(chips()).toHaveLength(1);
		expect(screen.getByTestId("harness-send")).toBeDisabled();
		expect(refusals()).toEqual(["contextWindow"]);
		expect(screen.getByTestId("harness-tray-refused")).toHaveTextContent(
			"This message is about 20k tokens; Fake Vision takes up to 12k in one message (80% of its 16k window, to leave room for the answer). Pick a model with a larger context, or remove a pasted text.",
		);
		fireEvent.click(screen.getByTestId("harness-settings-chip"));
		fireEvent.click(screen.getByTestId("harness-settings-model"));
		fireEvent.click(await screen.findByRole("option", { name: /Fake Big/ }));
		await waitFor(() => expect(screen.getByTestId("harness-send")).toBeEnabled());
		expect(refusals()).toEqual([]);
	});

	it("shows the running prompt's chips before the session stores the message", async () => {
		await renderView();
		paste(lines(42));
		fireEvent.click(screen.getByTestId("harness-send"));
		await waitFor(() => expect(request.sendHarnessMessage).toHaveBeenCalled());
		push({ runId: "run-1", kind: "turn-started", prompt: "", at: "", parts: [{ kind: "pasted", index: 0, lines: 42, chars: 400 }] });
		const shown = await screen.findByTestId("harness-message-paste");
		expect(shown).toHaveTextContent("42 lines");
	});

	it("gives a not-run message back with its pastes", async () => {
		await renderView();
		paste(lines(21));
		fireEvent.click(screen.getByTestId("harness-send"));
		await waitFor(() => expect(chips()).toHaveLength(0));
		push({ runId: "run-1", kind: "turn-ended", outcome: "aborted", notRun: true });
		await waitFor(() => expect(chips()).toHaveLength(1));
	});

	it("keeps a draft's pastes when the task is left and opened again", async () => {
		const view = await renderView();
		paste(lines(21));
		view.unmount();
		await renderView();
		expect(chips()).toHaveLength(1);
	});
});

describe("editing a message with pastes (A2)", () => {
	const stored = conversation({
		messages: [
			{ id: "u1", role: "user", at: "", text: "look", parts: [{ kind: "text", text: "look" }, { kind: "pasted", index: 0, lines: 21, chars: 300 }, { kind: "pasted", index: 1, lines: 21, chars: 300 }] },
			{ id: "a1", role: "assistant", at: "", blocks: [{ kind: "text", text: "seen" }] },
		],
	});

	it("puts the stored pastes back as chips and sends them with the edit", async () => {
		request.getHarnessConversation.mockResolvedValue(stored);
		await renderView();
		expect(await screen.findAllByTestId("harness-message-paste")).toHaveLength(2);
		fireEvent.click(screen.getByTestId("harness-edit-message"));
		await waitFor(() => expect(chips()).toHaveLength(2));
		expect(screen.getByTestId("harness-composer-input")).toHaveValue("look");
		fireEvent.click(within(chips()[0]).getByTestId("harness-tray-remove"));
		fireEvent.click(screen.getByTestId("harness-send"));
		await waitFor(() => expect(request.editHarnessMessage).toHaveBeenCalledWith({ ...ids, entryId: "u1", text: "look", pastes: [`stored paste 1\n${lines(PASTE_CHIP_MIN_LINES)}`] }));
	});

	it("says which stored pastes are gone or failed to load, and the draft's chips come back after", async () => {
		request.getHarnessConversation.mockResolvedValue(stored);
		request.readHarnessPastedText.mockImplementation(async ({ index }: { index: number }) => {
			if (index === 0) return { text: null };
			throw new Error("timed out");
		});
		await renderView();
		paste(lines(33));
		await screen.findAllByTestId("harness-message-paste");
		fireEvent.click(screen.getByTestId("harness-edit-message"));
		await waitFor(() => expect(refusals()).toEqual(["gone", "unreadable"]));
		expect(chips()).toHaveLength(0);
		fireEvent.click(screen.getByTestId("harness-edit-cancel"));
		await waitFor(() => expect(chips()).toHaveLength(1));
	});
});

describe("attachments, review 2693 delta", () => {
	it("admits images attached during an edit's load only where the stored ones leave room, and says so (n4)", async () => {
		request.getHarnessConversation.mockResolvedValue(
			conversation({ messages: [{ id: "u1", role: "user", at: "", text: "look", images: Array.from({ length: MAX_PROMPT_IMAGES }, (_, index) => ({ index, mimeType: "image/png" })) }] }),
		);
		const pending: Array<() => void> = [];
		request.readHarnessMessageImage.mockImplementation(({ index }: { index: number }) => new Promise((resolve) => pending.push(() => resolve({ dataUrl: `data:image/png;base64,${PNG}${index}` }))));
		await renderView();
		await screen.findAllByTestId("harness-message-image");
		fireEvent.click(screen.getByTestId("harness-edit-message"));
		const file = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1])], "added.png", { type: "image/png" });
		fireEvent.change(screen.getByTestId("harness-attach-input"), { target: { files: [file] } });
		await waitFor(() => expect(screen.queryAllByTestId("harness-tray-image")).toHaveLength(1));
		await act(async () => pending.splice(0).forEach((resolve) => resolve()));
		await waitFor(() => expect(screen.queryAllByTestId("harness-tray-image")).toHaveLength(MAX_PROMPT_IMAGES));
		expect(refusals()).toEqual(["count"]);
	});

	it("admits pastes added during an edit's load only where the stored ones leave room, and says so (review 2701 W3)", async () => {
		const stored = Array.from({ length: MAX_PROMPT_PASTES }, (_, index) => ({ kind: "pasted" as const, index, lines: 21, chars: 300 }));
		request.getHarnessConversation.mockResolvedValue(conversation({ messages: [{ id: "u1", role: "user", at: "", text: "look", parts: [{ kind: "text", text: "look" }, ...stored] }] }));
		const pending: Array<() => void> = [];
		request.readHarnessPastedText.mockImplementation(({ index }: { index: number }) => new Promise((resolve) => pending.push(() => resolve({ text: `stored ${index}\n${lines(PASTE_CHIP_MIN_LINES)}` }))));
		await renderView();
		await screen.findAllByTestId("harness-message-paste");
		fireEvent.click(screen.getByTestId("harness-edit-message"));
		paste(lines(33));
		expect(chips()).toHaveLength(1);
		await act(async () => pending.splice(0).forEach((resolve) => resolve()));
		await waitFor(() => expect(chips()).toHaveLength(MAX_PROMPT_PASTES));
		expect(refusals()).toEqual(["pasteCount"]);
	});

	it("gives a not-run message back with the draft's pastes only where the limits leave room (review 2701 N3)", async () => {
		await renderView();
		for (let n = 0; n < MAX_PROMPT_PASTES; n++) paste(lines(20 + n));
		fireEvent.click(screen.getByTestId("harness-send"));
		await waitFor(() => expect(chips()).toHaveLength(0));
		paste(lines(55));
		expect(chips()).toHaveLength(1);
		push({ runId: "run-1", kind: "turn-ended", outcome: "aborted", notRun: true });
		await waitFor(() => expect(chips()).toHaveLength(MAX_PROMPT_PASTES));
		expect(refusals()).toEqual(["pasteCount"]);
	});

	it("says so when the draft bound cleared a task's attachments, once (n5)", async () => {
		rememberAttachmentDraft(ids.taskId, { images: [], pastes: [trayPaste(lines(21))] });
		const huge = { images: [{ key: "k", name: "x", data: "", mimeType: "image/png", bytes: MAX_DRAFT_ATTACHMENT_BYTES }], pastes: [] };
		rememberAttachmentDraft("other", huge);
		const view = await renderView();
		expect(chips()).toHaveLength(0);
		expect(refusals()).toEqual(["cleared"]);
		expect(screen.getByTestId("harness-tray-refused")).toHaveTextContent("cleared to save memory");
		view.unmount();
		await renderView();
		expect(refusals()).toEqual([]);
	});
});
