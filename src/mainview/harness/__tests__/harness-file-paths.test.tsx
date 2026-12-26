import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type HarnessConversation, MAX_PROMPT_IMAGE_BYTES } from "../../../shared/harness-conversation";
import HarnessConversationView from "../../components/HarnessConversationView";
import { I18nProvider } from "../../i18n";
import { installImmediateIntersectionObserver } from "../../test-utils/immediate-intersection";
import { _resetComposerMemory } from "../HarnessComposer";
import { _resetComposerImages } from "../composer-images";
import { unsentDraftSpots } from "../unsent-drafts";

const request = vi.hoisted(() => ({
	getAgentRateLimits: async () => null,
	getHarnessConversation: vi.fn(),
	sendHarnessMessage: vi.fn(),
	listHarnessModels: vi.fn(),
	listHarnessSkills: vi.fn(),
	listExtensions: vi.fn(),
	getHarnessUsage: vi.fn(),
	readHarnessImage: vi.fn(async () => ({ dataUrl: null })),
	uploadFileBase64: vi.fn(),
}));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false }));

installImmediateIntersectionObserver();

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

/** One earlier prompt of the user's, for ↑ and for editing. */
const answered = () =>
	conversation({
		messages: [
			{ id: "u1", role: "user", at: "", text: "old prompt" },
			{ id: "a1", role: "assistant", at: "", blocks: [{ kind: "text", text: "done" }] },
		],
	});

const view = (taskId: string) => (
	<I18nProvider>
		<HarnessConversationView projectId="p1" taskId={taskId} navigate={vi.fn()} />
	</I18nProvider>
);

async function renderView() {
	const rendered = render(view("t1"));
	await screen.findByTestId("harness-composer");
	return rendered;
}

const input = () => screen.getByTestId("harness-composer-input") as HTMLTextAreaElement;
const type = (value: string) => fireEvent.change(input(), { target: { value } });
const pick = (...files: File[]) => fireEvent.change(screen.getByTestId("harness-attach-input"), { target: { files } });
const send = () => screen.getByTestId("harness-send");
const press = (key: string) => fireEvent.keyDown(input(), { key, code: key });
const PATH = "/wt/uploads/brief.pdf";
const pdf = () => new File(["%PDF-1.4"], "brief.pdf", { type: "application/pdf" });

/** Holds every upload until the test lands it. */
function holdUploads() {
	const held: Array<() => void> = [];
	request.uploadFileBase64.mockImplementation(({ filename }: { filename: string }) => new Promise((resolve) => held.push(() => resolve({ path: `/wt/uploads/${filename}` }))));
	return {
		count: () => held.length,
		land: () => act(async () => held.splice(0).forEach((resolve) => resolve())),
	};
}

beforeEach(() => {
	vi.clearAllMocks();
	_resetComposerMemory();
	_resetComposerImages();
	sessionStorage.clear();
	request.getHarnessConversation.mockResolvedValue(conversation());
	request.sendHarnessMessage.mockResolvedValue({ runId: "run-1" });
	request.listHarnessModels.mockResolvedValue([{ provider: "fake", id: "fake-vision", name: "Fake Vision", images: true }]);
	request.listHarnessSkills.mockResolvedValue({ scope: "own:", skills: [] });
	request.listExtensions.mockResolvedValue({ enabled: true, extensions: [] });
	request.getHarnessUsage.mockResolvedValue({ tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextTokens: null, model: null, costUsd: null, subscription: false, replies: 0 });
	request.uploadFileBase64.mockImplementation(async ({ filename }: { filename: string }) => ({ path: `/wt/uploads/${filename}` }));
});

describe("attaching a file that is not a picture", () => {
	it("uploads a picked PDF, types its path at the caret and sends it as text", async () => {
		await renderView();
		type("read please");
		input().setSelectionRange(4, 4);
		pick(pdf());
		await waitFor(() => expect(input().value).toBe("read /wt/uploads/brief.pdf please"));
		expect(request.uploadFileBase64).toHaveBeenCalledWith(expect.objectContaining({ projectId: "p1", filename: "brief.pdf" }));
		expect(screen.queryByTestId("harness-attachment-tray")).toBeNull();
		fireEvent.click(send());
		await waitFor(() => expect(request.sendHarnessMessage).toHaveBeenCalledWith({ projectId: "p1", taskId: "t1", text: "read /wt/uploads/brief.pdf please" }));
	});

	it("uploads a picture over the model's limit as a file and keeps a smaller one in the tray", async () => {
		await renderView();
		const big = new File(["big"], "big.png", { type: "image/png" });
		Object.defineProperty(big, "size", { value: MAX_PROMPT_IMAGE_BYTES + 1 });
		pick(big, new File(["small"], "small.png", { type: "image/png" }));
		await waitFor(() => expect(input().value).toBe("/wt/uploads/big.png "));
		await waitFor(() => expect(screen.getAllByTestId("harness-tray-image")).toHaveLength(1));
		expect(screen.queryByTestId("harness-tray-refused")).toBeNull();
	});

	it("keeps a selection: the path goes after it", async () => {
		await renderView();
		type("keep this");
		input().setSelectionRange(0, 4);
		pick(pdf());
		await waitFor(() => expect(input().value).toBe(`keep ${PATH} this`));
	});

	it("holds Send and counts as unsent until the upload lands", async () => {
		const uploads = holdUploads();
		await renderView();
		type("see");
		pick(pdf());
		expect(send()).toBeDisabled();
		expect(fireEvent.keyDown(input(), { key: "Tab", code: "Tab" })).toBe(false);
		fireEvent.keyDown(input(), { key: "Enter" });
		expect(request.sendHarnessMessage).not.toHaveBeenCalled();
		expect(unsentDraftSpots().map((spot) => spot.kind)).toContain("attachments");
		await waitFor(() => expect(uploads.count()).toBe(1));
		await uploads.land();
		await waitFor(() => expect(send()).toBeEnabled());
		expect(unsentDraftSpots().map((spot) => spot.kind)).not.toContain("attachments");
	});

	it("keeps a path that lands while a send is in flight, outside the sent text", async () => {
		let sent = () => {};
		request.sendHarnessMessage.mockImplementation(() => new Promise((resolve) => {
			sent = () => resolve({ runId: "run-1" });
		}));
		await renderView();
		type("hello");
		input().focus();
		input().setSelectionRange(2, 2);
		fireEvent.click(send());
		pick(pdf());
		await waitFor(() => expect(input().value).toBe(`hello ${PATH} `));
		type(`hello ${PATH} summari`);
		input().setSelectionRange(10, 10);
		await act(async () => sent());
		await waitFor(() => expect(input().value).toBe(` ${PATH} summari`));
		expect(input().selectionStart).toBe(5);
		expect(request.sendHarnessMessage).toHaveBeenCalledWith({ projectId: "p1", taskId: "t1", text: "hello" });
	});

	it("puts a path that lands mid-word at the end and leaves the caret in the word", async () => {
		const uploads = holdUploads();
		await renderView();
		input().focus();
		pick(pdf());
		type("please summari");
		input().setSelectionRange(11, 11);
		await waitFor(() => expect(uploads.count()).toBe(1));
		await uploads.land();
		expect(input().value).toBe(`please summari ${PATH} `);
		expect(input().selectionStart).toBe(11);
	});

	it("keeps a path that landed while the chat was left during a send", async () => {
		let sent = () => {};
		request.sendHarnessMessage.mockImplementation(() => new Promise((resolve) => {
			sent = () => resolve({ runId: "run-1" });
		}));
		const uploads = holdUploads();
		const rendered = await renderView();
		type("hello");
		fireEvent.click(send());
		pick(pdf());
		await waitFor(() => expect(uploads.count()).toBe(1));
		rendered.rerender(view("t2"));
		await waitFor(() => expect(input().value).toBe(""));
		await uploads.land();
		await act(async () => sent());
		rendered.rerender(view("t1"));
		await waitFor(() => expect(input().value).toBe(` ${PATH} `));
	});

	it("cannot send a message twice from a chat left and shown again before the answer", async () => {
		let sent = () => {};
		request.sendHarnessMessage.mockImplementation(() => new Promise((resolve) => {
			sent = () => resolve({ runId: "run-1" });
		}));
		const rendered = await renderView();
		type("hello");
		fireEvent.click(send());
		rendered.rerender(view("t2"));
		await waitFor(() => expect(input().value).toBe(""));
		rendered.rerender(view("t1"));
		await waitFor(() => expect(input().value).toBe("hello"));
		expect(send()).toBeDisabled();
		await act(async () => sent());
		await waitFor(() => expect(input().value).toBe(""));
	});

	it("takes a sent message out of the draft behind a prompt recalled before the answer", async () => {
		request.getHarnessConversation.mockResolvedValue(answered());
		let sent = () => {};
		request.sendHarnessMessage.mockImplementation(() => new Promise((resolve) => {
			sent = () => resolve({ runId: "run-1" });
		}));
		await renderView();
		type("hello");
		fireEvent.click(send());
		press("ArrowUp");
		await waitFor(() => expect(input().value).toBe("old prompt"));
		await act(async () => sent());
		expect(input().value).toBe("old prompt");
		press("ArrowDown");
		await waitFor(() => expect(input().value).toBe(""));
	});

	it("leaves a recalled prompt alone: the path waits in the draft it was given to", async () => {
		request.getHarnessConversation.mockResolvedValue(answered());
		const uploads = holdUploads();
		await renderView();
		type("draft");
		pick(pdf());
		press("ArrowUp");
		await waitFor(() => expect(input().value).toBe("old prompt"));
		await waitFor(() => expect(uploads.count()).toBe(1));
		await uploads.land();
		expect(input().value).toBe("old prompt");
		press("ArrowDown");
		await waitFor(() => expect(input().value).toBe(`draft ${PATH} `));
	});

	it("leaves an edit alone: the path comes back with the draft on Escape", async () => {
		request.getHarnessConversation.mockResolvedValue(answered());
		const uploads = holdUploads();
		await renderView();
		type("draft");
		pick(pdf());
		fireEvent.click(await screen.findByTestId("harness-edit-message"));
		await waitFor(() => expect(input().value).toBe("old prompt"));
		await waitFor(() => expect(uploads.count()).toBe(1));
		await uploads.land();
		expect(input().value).toBe("old prompt");
		press("Escape");
		await waitFor(() => expect(input().value).toBe(`draft ${PATH} `));
	});

	it("lands in the draft of the chat it was given to when another is on screen", async () => {
		const uploads = holdUploads();
		const rendered = await renderView();
		type("for the first");
		pick(pdf());
		await waitFor(() => expect(uploads.count()).toBe(1));
		rendered.rerender(view("t2"));
		await waitFor(() => expect(input().value).toBe(""));
		await uploads.land();
		expect(input().value).toBe("");
		rendered.rerender(view("t1"));
		await waitFor(() => expect(input().value).toBe("for the first /wt/uploads/brief.pdf "));
	});
});
