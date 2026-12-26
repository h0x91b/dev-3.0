import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type HarnessConversation, type HarnessConversationEvent, PASTE_CHIP_MIN_LINES } from "../../../shared/harness-conversation";
import HarnessConversationView from "../../components/HarnessConversationView";
import { I18nProvider } from "../../i18n";
import { installImmediateIntersectionObserver } from "../../test-utils/immediate-intersection";
import { HARNESS_EVENT } from "../useHarnessConversation";
import { _resetComposerMemory } from "../HarnessComposer";
import { _resetComposerImages } from "../composer-images";
import { _resetComposerPastes } from "../composer-pastes";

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
	it("sends the pastes' raw text beside the typed words, as a message even when the words are a command, and empties the tray", async () => {
		await renderView();
		fireEvent.change(screen.getByTestId("harness-composer-input"), { target: { value: "/compact" } });
		paste(lines(25).replaceAll("\n", "\r\n"));
		fireEvent.click(screen.getByTestId("harness-send"));
		// One newline convention: the chip counts lines, and the host fences the text, as the user sees it.
		await waitFor(() => expect(request.sendHarnessMessage).toHaveBeenCalledWith(expect.objectContaining({ ...ids, text: "/compact", pastes: [lines(25)] })));
		expect(request.compactHarnessConversation).not.toHaveBeenCalled();
		await waitFor(() => expect(chips()).toHaveLength(0));
	});

	it("a Send refused by an app restart under way is queued, not lost: the composer empties with no error", async () => {
		request.sendHarnessMessage.mockResolvedValue({ queued: "q-1" });
		await renderView();
		fireEvent.change(screen.getByTestId("harness-composer-input"), { target: { value: "after the update" } });
		paste(lines(25));
		fireEvent.click(screen.getByTestId("harness-send"));
		await waitFor(() => expect(request.sendHarnessMessage).toHaveBeenCalledWith(expect.objectContaining({ ...ids, text: "after the update", pastes: [lines(25)] })));
		await waitFor(() => expect(screen.getByTestId("harness-composer-input")).toHaveValue(""));
		expect(chips()).toHaveLength(0);
		expect(screen.queryByText(/Not sent:/)).not.toBeInTheDocument();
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
		await waitFor(() => expect(request.editHarnessMessage).toHaveBeenCalledWith(expect.objectContaining({ ...ids, entryId: "u1", text: "look", pastes: [`stored paste 1\n${lines(PASTE_CHIP_MIN_LINES)}`] })));
	});
});

