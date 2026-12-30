import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type HarnessConversation } from "../../../shared/harness-conversation";
import HarnessConversationView from "../../components/HarnessConversationView";
import { I18nProvider } from "../../i18n";
import { installImmediateIntersectionObserver } from "../../test-utils/immediate-intersection";
import { _resetComposerMemory } from "../HarnessComposer";
import { _resetComposerImages } from "../composer-images";
import { _resetComposerPastes } from "../composer-pastes";
import { hasUnsavedInput } from "../unsent-drafts";
import { _resetUnsentText, startUnsentText } from "../../unsent-text";
import { UnsentTextStore } from "../../../bun/unsent-text";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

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
	listUnsentText: vi.fn(),
	saveUnsentText: vi.fn(),
	putUnsentAttachment: vi.fn(),
	readUnsentAttachment: vi.fn(),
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
		unsentTurn: null,
		composer: { account: { id: "acc-1", label: "Work", signedIn: true, status: "ready" }, choice },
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
	// The box hears of other windows from its effect on, which may run after it is on screen.
	await act(async () => {});
	return view;
}

const input = () => screen.getByTestId("harness-composer-input") as HTMLTextAreaElement;
const type = (value: string) => fireEvent.change(input(), { target: { value } });

let root = "";
let disk: UnsentTextStore;
afterEach(() => vi.waitFor(() => rmSync(root, { recursive: true, force: true })));

beforeEach(() => {
	vi.clearAllMocks();
	_resetComposerMemory();
	_resetComposerImages();
	_resetComposerPastes();
	_resetUnsentText();
	root = mkdtempSync(join(tmpdir(), "unsent-"));
	disk = new UnsentTextStore(root);
	request.listUnsentText.mockImplementation(async () => ({ entries: disk.list() }));
	request.saveUnsentText.mockImplementation(async (params: Parameters<UnsentTextStore["save"]>[0]) => {
		const saved = disk.save(params);
		await disk.written(params.key);
		return saved;
	});
	request.putUnsentAttachment.mockImplementation(async ({ key, data }: { key: string; data: string }) => ({ id: disk.putBlob(key, data) }));
	request.readUnsentAttachment.mockImplementation(async ({ key, id }: { key: string; id: string }) => ({ data: disk.readBlob(key, id) }));
	request.getHarnessConversation.mockResolvedValue(conversation());
	request.sendHarnessMessage.mockResolvedValue({ runId: "run-1" });
	request.listHarnessModels.mockResolvedValue([{ provider: "fake", id: "fake-vision", name: "Fake Vision", images: true }]);
	request.listHarnessSkills.mockResolvedValue({ scope: "own:", skills: [] });
	request.listExtensions.mockResolvedValue({ enabled: true, extensions: [] });
	request.getHarnessUsage.mockResolvedValue({ tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextTokens: null, model: null, costUsd: null, subscription: false, replies: 0 });
});

/** The page dies without a word and starts again on the same disk. */
async function restartPage(view: { unmount: () => void }) {
	view.unmount();
	_resetUnsentText();
	_resetComposerMemory();
	await startUnsentText();
	return renderView();
}
const saved = () => waitFor(() => expect(JSON.stringify(disk.list())).toContain("half a thought"));

describe("unsent text on disk", () => {
	it("comes back in its own chat after a kill, a picture and a stash with it, and never in another chat", async () => {
		await startUnsentText();
		const view = await renderView();
		type("set aside");
		fireEvent.keyDown(input(), { key: "s", code: "KeyS", ctrlKey: true });
		type("half a thought");
		const picture = new File([new Uint8Array([1, 2, 3])], "a.png", { type: "image/png" });
		fireEvent.change(screen.getByTestId("harness-attach-input"), { target: { files: [picture] } });
		await waitFor(() => expect(JSON.stringify(disk.list())).toContain("a.png"));
		await saved();
		const back = await restartPage(view);
		expect(input().value).toBe("half a thought");
		expect(await screen.findByTestId("harness-tray-image")).toBeInTheDocument();
		expect(screen.getByTestId("harness-stash-preview")).toHaveTextContent("set aside");
		back.unmount();
		await renderView("t2");
		expect(input().value).toBe("");
		expect(screen.queryByTestId("harness-tray-image")).toBeNull();
	});

	it("a sent message does not come back, even when dev3 dies before the page hears its answer", async () => {
		await startUnsentText();
		const view = await renderView();
		type("half a thought");
		await saved();
		request.sendHarnessMessage.mockImplementation((params: { text: string; draft: Parameters<UnsentTextStore["take"]>[0] }) => {
			disk.take(params.draft);
			return new Promise(() => {});
		});
		fireEvent.keyDown(input(), { key: "Enter", code: "Enter" });
		// A save already on its way arrives after the send.
		type("half a thought, and more");
		await waitFor(() => expect(JSON.stringify(disk.list())).toContain(", and more"));
		await restartPage(view);
		expect(input().value).toBe(", and more");
	});

	it("follows another window, and keeps both texts when the two typed at once", async () => {
		await startUnsentText();
		await renderView();
		const elsewhere = (text: string, base: number) => disk.save({ key: "t1/draft", base, value: { text }, idleMs: 5_000, by: "other" }) as { rev: number };
		const { rev } = elsewhere("from the phone", 0);
		act(() => void window.dispatchEvent(new CustomEvent("rpc:unsentTextChanged", { detail: { key: "t1/draft", rev, value: { text: "from the phone" }, by: "other" } })));
		expect(input().value).toBe("from the phone");
		elsewhere("typed there meanwhile", rev);
		type("half a thought");
		expect(await screen.findByTestId("harness-stash-preview")).toHaveTextContent("typed there meanwhile");
		await saved();
		expect(input().value).toBe("half a thought");
	});

	it("shows another window's text that came while a save here still waited for the disk", async () => {
		await startUnsentText();
		await renderView();
		let land = () => {};
		request.saveUnsentText.mockImplementationOnce((params: Parameters<UnsentTextStore["save"]>[0]) => {
			const answer = disk.save(params);
			return new Promise((done) => (land = () => done(answer)));
		});
		type("half a thought");
		await saved();
		const value = { text: "half a thought, finished on the phone" };
		const { rev } = disk.save({ key: "t1/draft", base: disk.list()[0].rev, value, idleMs: 0, by: "other" }) as { rev: number };
		act(() => void window.dispatchEvent(new CustomEvent("rpc:unsentTextChanged", { detail: { key: "t1/draft", rev, value, by: "other" } })));
		await act(async () => land());
		await waitFor(() => expect(input().value).toBe(value.text));
	});

	it("words typed after another window's text took the box during a send are not cut as sent", async () => {
		await startUnsentText();
		await renderView();
		type("First");
		await waitFor(() => expect(JSON.stringify(disk.list())).toContain("First"));
		await waitFor(() => expect(request.saveUnsentText.mock.settledResults[0]?.type).toBe("fulfilled"));
		let answer = () => {};
		request.sendHarnessMessage.mockImplementation((params: { draft: Parameters<UnsentTextStore["take"]>[0] }) => new Promise((done) => (answer = () => {
			disk.take(params.draft);
			done({ runId: "run-1" });
		})));
		fireEvent.keyDown(input(), { key: "Enter", code: "Enter" });
		await waitFor(() => expect(request.sendHarnessMessage).toHaveBeenCalled());
		const value = { text: "Firstly" };
		const { rev } = disk.save({ key: "t1/draft", base: disk.list()[0].rev, value, idleMs: 0, by: "other" }) as { rev: number };
		act(() => void window.dispatchEvent(new CustomEvent("rpc:unsentTextChanged", { detail: { key: "t1/draft", rev, value, by: "other" } })));
		type("Firstly!");
		// Past the pause a save waits for.
		await act(() => new Promise((done) => setTimeout(done, 400)));
		await act(async () => {
			answer();
			await new Promise((done) => setTimeout(done, 400));
		});
		expect(input().value).toBe("Firstly!");
		expect(disk.value("t1/draft")).toEqual({ text: "Firstly!" });
	});

	it("text the disk refuses holds a restart; saved text does not", async () => {
		await startUnsentText();
		await renderView();
		type("half a thought");
		await saved();
		await waitFor(() => expect(hasUnsavedInput()).toBe(false));
		request.saveUnsentText.mockRejectedValueOnce(new Error("disk full"));
		type("no room");
		await waitFor(() => expect(hasUnsavedInput()).toBe(true));
	});
});
