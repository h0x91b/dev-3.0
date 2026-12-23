import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../../i18n";
import { _resetAttachmentPreview, AttachmentPreviewHost, closeAttachmentPreviewOf } from "../AttachmentPreview";
import { _resetComposerPastes } from "../composer-pastes";
import HarnessComposer, { _resetComposerMemory } from "../HarnessComposer";
import { hasUnsentDraft } from "../unsent-drafts";

const request = vi.hoisted(() => ({
	sendHarnessMessage: vi.fn(),
	editHarnessMessage: vi.fn(),
	readHarnessPastedText: vi.fn(),
	getAgentRateLimits: async () => null,
	listHarnessModels: vi.fn(),
	listHarnessSkills: vi.fn(),
	listExtensions: vi.fn(),
	getHarnessUsage: vi.fn(),
	listRecalledHarnessSteers: vi.fn(),
}));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false, getRpcConnectionState: () => "connected" }));
vi.mock("../../toast", () => ({ toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() } }));

const composer = { account: { id: "a", label: "Work", email: null, signedIn: true, status: "ready" as const }, choice: { accountId: "a", model: { provider: "fake", id: "one" }, thinkingLevel: null } };
const long = (tag: string) => Array.from({ length: 25 }, (_, line) => `\t${tag} ${line}  `).join("\n");

function Chat({ taskId, editing = null }: { taskId: string; editing?: React.ComponentProps<typeof HarnessComposer>["editing"] }) {
	return (
		<I18nProvider>
			<div data-conversation={`p1/${taskId}`}>
				<HarnessComposer key={taskId} projectId="p1" taskId={taskId} composer={composer} runningRunId={null} editing={editing} onMode={vi.fn()} onModel={vi.fn()} onAccount={vi.fn()} onThinkingLevel={vi.fn()} navigate={vi.fn()} />
			</div>
			<AttachmentPreviewHost />
		</I18nProvider>
	);
}
const box = () => screen.getByRole("textbox", { name: "Message" });
const paste = (text: string) => fireEvent.paste(box(), { clipboardData: { files: [], types: ["text/plain"], getData: () => text } });
const card = (n: number) => screen.getByRole("button", { name: new RegExp(`^Pasted text ${n}: .* Edit$`) });
const editor = () => screen.findByRole("textbox", { name: /^Pasted text/ });
const save = () => screen.getByTestId("harness-paste-save");
const sentPastes = () => request.sendHarnessMessage.mock.calls.map(([params]) => params.pastes);
async function open(n: number) {
	fireEvent.click(card(n));
	return editor();
}

beforeEach(() => {
	vi.clearAllMocks();
	_resetAttachmentPreview();
	_resetComposerMemory();
	_resetComposerPastes();
	request.sendHarnessMessage.mockResolvedValue({ runId: "r1" });
	request.editHarnessMessage.mockResolvedValue({ runId: "r1" });
	request.listHarnessModels.mockResolvedValue([]);
	request.listHarnessSkills.mockResolvedValue({ scope: "own:", skills: [] });
	request.listExtensions.mockResolvedValue({ enabled: true, extensions: [] });
	request.getHarnessUsage.mockResolvedValue(null);
	request.listRecalledHarnessSteers.mockResolvedValue([]);
});

describe("editing a draft's pasted text", () => {
	it("saves into the same place among identical pastes and sends exactly that, once", async () => {
		render(<Chat taskId="t1" />);
		for (const text of [long("twin"), long("other"), long("twin")]) paste(text);
		fireEvent.input(await open(3), { target: { value: `  new\n${long("twin")}\n\n` } });
		await userEvent.click(save());
		await waitFor(() => expect(card(3)).toHaveFocus());
		expect(request.sendHarnessMessage).not.toHaveBeenCalled();
		fireEvent.keyDown(box(), { key: "Enter" });
		await waitFor(() => expect(sentPastes()).toEqual([[long("twin"), long("other"), `  new\n${long("twin")}\n\n`]]));
	});

	it.each([
		["Escape", () => fireEvent.keyDown(window, { key: "Escape" })],
		["Cancel", () => fireEvent.click(screen.getByTestId("harness-paste-cancel"))],
	])("leaves the original on %s", async (_name, leave) => {
		render(<Chat taskId="t1" />);
		paste(long("a"));
		fireEvent.input(await open(1), { target: { value: "junk" } });
		leave();
		await waitFor(() => expect(screen.queryByTestId("harness-attachment-preview")).toBeNull());
		expect(await open(1)).toHaveValue(long("a"));
		expect(request.sendHarnessMessage).not.toHaveBeenCalled();
	});

	it("keeps an edit through a click outside and an input method's Escape", async () => {
		render(<Chat taskId="t1" />);
		paste(long("a"));
		const field = await open(1);
		fireEvent.input(field, { target: { value: "half" } });
		fireEvent.mouseDown(screen.getByTestId("harness-attachment-preview-backdrop"));
		fireEvent.compositionStart(field);
		fireEvent.keyDown(window, { key: "Escape" });
		fireEvent.compositionEnd(field);
		expect(field).toHaveValue("half");
	});

	it("refuses an empty text and removes the paste only when asked", async () => {
		render(<Chat taskId="t1" />);
		paste(long("a"));
		fireEvent.input(await open(1), { target: { value: " \n " } });
		expect(save()).toBeDisabled();
		expect(screen.getByTestId("harness-paste-status")).toHaveTextContent("Empty text can't be sent");
		expect(card(1)).toBeInTheDocument();
		await userEvent.click(screen.getByTestId("harness-paste-remove"));
		await waitFor(() => expect(screen.queryByTestId("harness-tray-paste")).toBeNull());
	});

	it("holds the other attachments back while an edit is unsaved", async () => {
		render(<Chat taskId="t1" />);
		paste(long("a"));
		paste(long("b"));
		const field = await open(1);
		expect(screen.getByTestId("harness-attachment-preview-next")).toBeEnabled();
		fireEvent.input(field, { target: { value: "half" } });
		expect(screen.getByTestId("harness-attachment-preview-next")).toBeDisabled();
	});

	it("never steps off an unsaved edit with the arrow keys, wherever focus is", async () => {
		render(<Chat taskId="t1" />);
		paste(long("a"));
		paste(long("b"));
		const field = await open(1);
		fireEvent.input(field, { target: { value: "half" } });
		for (const from of [field, screen.getByTestId("harness-paste-cancel"), screen.getByTestId("harness-attachment-preview")]) fireEvent.keyDown(from, { key: "ArrowRight" });
		expect(await editor()).toBe(field);
		expect(field).toHaveValue("half");
	});

	it("shows the draft, not an edit already undone, after stepping away and back", async () => {
		const view = render(<Chat taskId="t1" />);
		paste(long("a"));
		paste(long("b"));
		fireEvent.input(await open(1), { target: { value: "half" } });
		act(() => closeAttachmentPreviewOf("p1/t1"));
		view.rerender(<Chat taskId="t2" />);
		view.rerender(<Chat taskId="t1" />);
		fireEvent.input(await editor(), { target: { value: long("a") } });
		const dialog = screen.getByTestId("harness-attachment-preview");
		fireEvent.keyDown(dialog, { key: "ArrowRight" });
		await waitFor(() => expect(screen.getByTestId("harness-attachment-preview-text")).toHaveValue(long("b")));
		fireEvent.keyDown(dialog, { key: "ArrowLeft" });
		await waitFor(() => expect(screen.getByTestId("harness-attachment-preview-text")).toHaveValue(long("a")));
	});

	it("brings an unsaved edit back with its chat, and counts it as unsent meanwhile", async () => {
		const view = render(<Chat taskId="t1" />);
		paste(long("a"));
		fireEvent.input(await open(1), { target: { value: "half done" } });
		act(() => closeAttachmentPreviewOf("p1/t1"));
		view.rerender(<Chat taskId="t2" />);
		expect(screen.queryByTestId("harness-attachment-preview")).toBeNull();
		expect(hasUnsentDraft()).toBe(true);
		view.rerender(<Chat taskId="t1" />);
		expect(await editor()).toHaveValue("half done");
		await userEvent.click(save());
		expect(await open(1)).toHaveValue("half done");
	});

	it("keeps the edit on screen when a send already carries the old text", async () => {
		let sent = (_: { runId: string }) => {};
		request.sendHarnessMessage.mockReturnValue(new Promise((resolve) => (sent = resolve)));
		render(<Chat taskId="t1" />);
		paste(long("a"));
		fireEvent.keyDown(box(), { key: "Enter" });
		const field = await open(1);
		fireEvent.input(field, { target: { value: "too late" } });
		await userEvent.click(save());
		expect(screen.getByTestId("harness-paste-status")).toHaveTextContent("Copy your text to keep it");
		await act(async () => sent({ runId: "r1" }));
		await userEvent.click(save());
		expect(field).toHaveValue("too late");
		expect(sentPastes()).toEqual([[long("a")]]);
	});

	it("sends an edited paste with an edited message, and never rewrites the draft it borrowed the box from", async () => {
		request.readHarnessPastedText.mockResolvedValue({ text: long("stored") });
		const view = render(<Chat taskId="t1" />);
		paste(long("draft"));
		view.rerender(<Chat taskId="t1" editing={{ entryId: "u1", text: "old", pastes: [{ kind: "pasted", index: 0, lines: 25, chars: long("stored").length }] }} />);
		await waitFor(() => expect(screen.getByTestId("harness-tray-paste")).toHaveAttribute("title", expect.stringContaining("stored")));
		fireEvent.input(await open(1), { target: { value: "stored, edited" } });
		await userEvent.click(save());
		fireEvent.keyDown(box(), { key: "Enter" });
		await waitFor(() => expect(request.editHarnessMessage).toHaveBeenCalledWith(expect.objectContaining({ entryId: "u1", pastes: ["stored, edited"] })));
		view.rerender(<Chat taskId="t1" />);
		expect(await open(1)).toHaveValue(long("draft"));
	});
});
