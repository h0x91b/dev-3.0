import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ScheduledMessagesChip from "../ScheduledMessagesChip";
import { I18nProvider } from "../../i18n";
import type { Project, Task } from "../../../shared/types";

vi.mock("../../rpc", () => ({
	api: {
		request: {
			cancelScheduledMessage: vi.fn().mockResolvedValue({ id: "t1", scheduledMessages: [] }),
			sendScheduledMessageNow: vi.fn().mockResolvedValue({ id: "t1", scheduledMessages: [] }),
			sendMessageDraft: vi.fn().mockResolvedValue({ id: "t1" }),
			saveMessageDraft: vi.fn().mockResolvedValue({ id: "t1" }),
		},
	},
}));

vi.mock("../../toast", () => ({ toast: { error: vi.fn(), info: vi.fn() } }));

import { api } from "../../rpc";
import { toast } from "../../toast";

const mockedApi = api as unknown as {
	request: {
		cancelScheduledMessage: ReturnType<typeof vi.fn>;
		sendScheduledMessageNow: ReturnType<typeof vi.fn>;
		sendMessageDraft: ReturnType<typeof vi.fn>;
		saveMessageDraft: ReturnType<typeof vi.fn>;
	};
};

const project = { id: "p1" } as unknown as Project;

function makeTask(scheduledMessages: Task["scheduledMessages"]): Task {
	return { id: "t1", scheduledMessages } as unknown as Task;
}

function renderChip(task: Task, dispatch = vi.fn()) {
	return render(
		<I18nProvider>
			<ScheduledMessagesChip task={task} project={project} dispatch={dispatch} />
		</I18nProvider>,
	);
}

describe("ScheduledMessagesChip", () => {
	beforeEach(() => vi.clearAllMocks());

	it("opens the popover and cancels the soonest message", async () => {
		const dispatch = vi.fn();
		renderChip(makeTask([
			{ id: "m1", text: "continue", at: new Date(Date.now() + 600_000).toISOString(), target: { kind: "agent" } },
		]), dispatch);
		await userEvent.click(screen.getByTestId("task-card-scheduled-message-badge"));
		await userEvent.click(screen.getByText("Cancel"));
		expect(mockedApi.request.cancelScheduledMessage).toHaveBeenCalledWith({ taskId: "t1", projectId: "p1", messageId: "m1" });
	});

	it("sends the soonest message immediately from the popover", async () => {
		renderChip(makeTask([
			{ id: "m1", text: "continue", at: new Date(Date.now() + 600_000).toISOString(), target: { kind: "agent" } },
		]));
		await userEvent.click(screen.getByTestId("task-card-scheduled-message-badge"));
		await userEvent.click(screen.getByText("Send now"));
		expect(mockedApi.request.sendScheduledMessageNow).toHaveBeenCalledWith({ taskId: "t1", projectId: "p1", messageId: "m1" });
	});

	describe("message draft", () => {
		const draftTask = (draft: Task["messageDraft"], status = "in-progress") =>
			({ id: "t1", status, scheduledMessages: [], messageDraft: draft }) as unknown as Task;

		it("sends and discards the draft from the popover", async () => {
			renderChip(draftTask({ text: "later thought", updatedAt: "x" }));
			await userEvent.click(screen.getByTestId("task-card-scheduled-message-badge"));
			await userEvent.click(screen.getByText("Send now"));
			expect(mockedApi.request.sendMessageDraft).toHaveBeenCalledWith({ taskId: "t1", projectId: "p1" });
			await userEvent.click(screen.getByTestId("task-card-scheduled-message-badge"));
			await userEvent.click(screen.getByText("Discard"));
			expect(mockedApi.request.saveMessageDraft).toHaveBeenCalledWith({ taskId: "t1", projectId: "p1", text: "" });
		});

		it("Undo leaves a newer draft alone and says so", async () => {
			renderChip(draftTask({ text: "keep this", updatedAt: "x" }));
			await userEvent.click(screen.getByTestId("task-card-scheduled-message-badge"));
			await userEvent.click(screen.getByText("Discard"));
			await vi.waitFor(() => expect(toast.info).toHaveBeenCalled());
			mockedApi.request.saveMessageDraft.mockRejectedValueOnce(new Error("message-draft-changed"));
			vi.mocked(toast.info).mock.calls[0]![1]!.actions![0]!.onClick();
			await vi.waitFor(() => expect(toast.info).toHaveBeenLastCalledWith("Not restored: a newer draft is already saved", expect.anything()));
		});
	});
});
