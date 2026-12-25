import { describe, it, expect, vi, afterEach } from "vitest";
import { act, render, screen, cleanup, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ScheduleMessageModal from "../ScheduleMessageModal";
import { I18nProvider } from "../../i18n";
import type { Project, Task } from "../../../shared/types";

vi.mock("../../rpc", () => ({
	api: {
		request: {
			scheduleMessage: vi.fn().mockResolvedValue({ id: "t1", scheduledMessages: [] }),
			saveMessageDraft: vi.fn().mockResolvedValue({ id: "t1" }),
			sendMessageDraft: vi.fn().mockResolvedValue({ id: "t1" }),
			tmuxLayout: vi.fn().mockResolvedValue({ sessionName: "dev3-t1", exists: true, windows: [], panes: [] }),
			uploadFileBase64: vi.fn(),
			readImageBase64: vi.fn().mockResolvedValue(null),
		},
	},
}));

import { api } from "../../rpc";
const mockedApi = vi.mocked(api, true);

const task = {
	id: "task-abcdef12",
	projectId: "proj-1",
	seq: 7,
	title: "Do the thing",
	status: "in-progress",
	worktreePath: "/tmp/wt",
} as unknown as Task;

const project = { id: "proj-1", name: "Proj" } as unknown as Project;

function renderModal(initialText?: string, taskOverride: Partial<Task> = {}) {
	const dispatch = vi.fn();
	const onClose = vi.fn();
	const view = render(
		<I18nProvider>
			<ScheduleMessageModal task={{ ...task, ...taskOverride }} project={project} dispatch={dispatch} onClose={onClose} initialText={initialText} />
		</I18nProvider>,
	);
	return { dispatch, onClose, unmount: view.unmount };
}

/** The timed "Send later" path sits behind the In… mode now. */
async function pickLater() {
	await userEvent.click(screen.getByRole("button", { name: "In…" }));
}

afterEach(() => {
	cleanup();
	vi.mocked(api.request.tmuxLayout).mockResolvedValue({ sessionName: "dev3-t1", exists: true, windows: [], panes: [] } as never);
	vi.clearAllMocks();
});

describe("ScheduleMessageModal", () => {
	it("schedules with the resolved ISO time and the agent target by default", async () => {
		mockedApi.request.scheduleMessage.mockResolvedValue({ id: task.id, scheduledMessages: [] } as never);
		renderModal();
		await pickLater();
		await userEvent.type(screen.getByTestId("schedule-message-input"), "continue when green");
		await userEvent.click(screen.getByRole("button", { name: /schedule/i }));
		await waitFor(() => expect(mockedApi.request.scheduleMessage).toHaveBeenCalled());
		const call = mockedApi.request.scheduleMessage.mock.calls[0]![0];
		expect(call.taskId).toBe(task.id);
		expect(call.projectId).toBe(project.id);
		expect(call.text).toBe("continue when green");
		expect(call.target).toEqual({ kind: "agent" });
		expect(new Date(call.at).getTime()).toBeGreaterThan(Date.now());
	});

	describe("message draft (#2281)", () => {
		function backdrop() {
			return screen.getByRole("dialog").parentElement!;
		}

		it("Not now keeps an armed draft as a note, disarmed, without sending", async () => {
			const { onClose } = renderModal(undefined, { messageDraft: { text: "later", sendOnStop: true, updatedAt: "t0" }, status: "review-by-user" });
			await userEvent.click(screen.getByRole("button", { name: "Not now" }));
			await userEvent.click(screen.getByRole("button", { name: "Keep as draft" }));
			await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
			expect(mockedApi.request.saveMessageDraft).toHaveBeenLastCalledWith({ taskId: task.id, projectId: project.id, text: "later", sendOnStop: false, expectedUpdatedAt: "t0", strict: true });
			expect(mockedApi.request.sendMessageDraft).not.toHaveBeenCalled();
		});

		it("Discard waits for an autosave still in flight, so the old text cannot come back", async () => {
			let finishSave!: (v: unknown) => void;
			mockedApi.request.saveMessageDraft.mockImplementationOnce(() => new Promise((r) => { finishSave = r; }) as never);
			const { unmount } = renderModal(undefined, { messageDraft: { text: "old", updatedAt: "t0" } });
			await userEvent.type(screen.getByTestId("schedule-message-input"), " more");
			await waitFor(() => expect(mockedApi.request.saveMessageDraft).toHaveBeenCalledTimes(1));
			fireEvent.click(screen.getByTestId("message-draft-discard"));
			expect(mockedApi.request.saveMessageDraft).toHaveBeenCalledTimes(1);
			await act(async () => finishSave({ id: task.id }));
			await waitFor(() => expect(mockedApi.request.saveMessageDraft).toHaveBeenLastCalledWith(expect.objectContaining({ text: "" })));
			unmount();
		});

		it("refuses Send on stop once when the draft was sent meanwhile, then saves on the second click", async () => {
			mockedApi.request.saveMessageDraft.mockRejectedValueOnce(new Error("message-draft-changed"));
			const { onClose } = renderModal(undefined, { messageDraft: { text: "then rebase", sendOnStop: true, updatedAt: "t0" } });
			await userEvent.click(screen.getByRole("button", { name: "Send on stop" }));
			expect(await screen.findByText(/sent or changed while the window was open/)).toBeInTheDocument();
			expect(onClose).not.toHaveBeenCalled();
			await userEvent.click(screen.getByRole("button", { name: "Send on stop" }));
			await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
			expect(mockedApi.request.saveMessageDraft).toHaveBeenLastCalledWith(expect.objectContaining({ sendOnStop: true, strict: true }));
		});

		it("retries a failed autosave when the window closes", async () => {
			mockedApi.request.saveMessageDraft.mockRejectedValueOnce(new Error("busy"));
			const { unmount } = renderModal();
			await userEvent.type(screen.getByTestId("schedule-message-input"), "keep me");
			await waitFor(() => expect(mockedApi.request.saveMessageDraft).toHaveBeenCalledTimes(1));
			await act(async () => {});
			unmount();
			await waitFor(() => expect(mockedApi.request.saveMessageDraft).toHaveBeenCalledTimes(2));
		});

		it("Now saves strictly, so a draft already sent while the window was open is not sent again", async () => {
			mockedApi.request.saveMessageDraft.mockRejectedValueOnce(new Error("message-draft-changed"));
			const { onClose } = renderModal(undefined, { status: "review-by-user", messageDraft: { text: "go on", updatedAt: "t0" } });
			await userEvent.click(screen.getByRole("button", { name: "Now" }));
			await userEvent.click(screen.getByRole("button", { name: "Send now" }));
			expect(await screen.findByText(/sent or changed while the window was open/)).toBeInTheDocument();
			expect(mockedApi.request.saveMessageDraft).toHaveBeenLastCalledWith(expect.objectContaining({ text: "go on", expectedUpdatedAt: "t0", strict: true }));
			expect(mockedApi.request.sendMessageDraft).not.toHaveBeenCalled();
			expect(onClose).not.toHaveBeenCalled();
		});

		it("closes at once on Escape and flushes the last keystrokes", async () => {
			const { onClose, unmount } = renderModal();
			await userEvent.type(screen.getByTestId("schedule-message-input"), "important prompt");
			await userEvent.keyboard("{Escape}");
			expect(onClose).toHaveBeenCalledTimes(1);
			unmount();
			await waitFor(() => expect(mockedApi.request.saveMessageDraft).toHaveBeenCalledWith(expect.objectContaining({ text: "important prompt" })));
		});

		it("scheduling for later clears the draft so the text is not sent twice", async () => {
			const { onClose } = renderModal(undefined, { messageDraft: { text: "saved words", updatedAt: "2026-11-11T00:00:00Z" } });
			await pickLater();
			await userEvent.click(screen.getByRole("button", { name: /schedule/i }));
			await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
			expect(mockedApi.request.scheduleMessage).toHaveBeenCalledWith(expect.objectContaining({ text: "saved words" }));
			expect(mockedApi.request.saveMessageDraft).toHaveBeenLastCalledWith(expect.objectContaining({ text: "" }));
		});

		it("cannot be dismissed while scheduling is in flight, and schedules exactly once", async () => {
			let resolve!: (v: unknown) => void;
			mockedApi.request.scheduleMessage.mockImplementation(() => new Promise((r) => { resolve = r; }) as never);
			const { onClose } = renderModal();
			await pickLater();
			await userEvent.type(screen.getByTestId("schedule-message-input"), "go");
			const submit = screen.getByRole("button", { name: /schedule/i });
			fireEvent.click(submit);
			fireEvent.click(submit);
			await userEvent.keyboard("{Escape}");
			fireEvent.mouseDown(backdrop());
			fireEvent.click(backdrop());
			expect(onClose).not.toHaveBeenCalled();
			expect(mockedApi.request.scheduleMessage).toHaveBeenCalledTimes(1);
			await act(async () => resolve({ id: task.id, scheduledMessages: [] }));
			expect(onClose).toHaveBeenCalledTimes(1);
		});

		it("keeps the message and shows the error when scheduling fails", async () => {
			mockedApi.request.scheduleMessage.mockRejectedValue(new Error("socket gone"));
			const { onClose } = renderModal();
			await pickLater();
			const input = screen.getByTestId("schedule-message-input") as HTMLTextAreaElement;
			await userEvent.type(input, "retry me");
			await userEvent.click(screen.getByRole("button", { name: /schedule/i }));
			expect(await screen.findByText(/socket gone/)).toBeInTheDocument();
			expect(onClose).not.toHaveBeenCalled();
			expect(input.value).toBe("retry me");
		});
	});
});
