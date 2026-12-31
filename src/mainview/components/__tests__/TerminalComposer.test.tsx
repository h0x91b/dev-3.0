import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import TerminalComposer, {} from "../TerminalComposer";
import type { TerminalHandle } from "../../TerminalView";
import type { Project, Task } from "../../../shared/types";
import { I18nProvider } from "../../i18n";
import { uploadDroppedFile } from "../../utils/uploadDroppedFile";
import { toast } from "../../toast";

vi.mock("../../utils/uploadDroppedFile", () => ({
	uploadDroppedFile: vi.fn(),
}));

vi.mock("../ScheduleMessageModal", () => ({
	default: ({ initialText, onClose }: { initialText?: string; onClose: () => void }) => (
		<div data-testid="schedule-modal-stub">
			<span data-testid="schedule-modal-seed">{initialText}</span>
			<button type="button" onClick={onClose}>close-stub</button>
		</div>
	),
}));
vi.mock("../../toast", () => ({
	toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() },
}));

const uploadDroppedFileMock = vi.mocked(uploadDroppedFile);

let restoreVisualViewport: (() => void) | undefined;

function makeHandle(): TerminalHandle {
	return {
		sendInput: vi.fn(),
		paste: vi.fn(),
		submit: vi.fn(),
		focus: vi.fn(),
		blur: vi.fn(),
	claimWriter: vi.fn(),
		scrollToBottom: vi.fn(),
		pathShell: "posix",
		dropFiles: vi.fn(),
	};
}

function renderComposer(handle: TerminalHandle, projectId?: string) {
	return render(
		<I18nProvider>
			<TerminalComposer handle={handle} projectId={projectId} />
		</I18nProvider>,
	);
}

afterEach(() => {
	cleanup();
	restoreVisualViewport?.();
	restoreVisualViewport = undefined;
	delete document.documentElement.dataset.composerFocused;
	vi.clearAllMocks();
});

describe("TerminalComposer", () => {
	it("moves the composer text into the message window, so reopening cannot add it twice", async () => {
		const task = { id: "t1", status: "in-progress", worktreePath: "/w" } as unknown as Task;
		const project = { id: "p1" } as unknown as Project;
		render(
			<I18nProvider>
				<TerminalComposer handle={makeHandle()} task={task} project={project} dispatch={vi.fn()} />
			</I18nProvider>,
		);
		const input = screen.getByTestId("terminal-composer-input");
		await userEvent.type(input, "later thought");
		await userEvent.click(screen.getByRole("button", { name: "Message agent" }));
		expect(screen.getByTestId("schedule-modal-seed").textContent).toBe("later thought");
		expect(input).toHaveValue("");
		await userEvent.click(screen.getByText("close-stub"));
		expect(screen.queryByTestId("schedule-modal-stub")).toBeNull();
		expect(screen.getByRole("button", { name: "Message agent" })).toBeDisabled();
	});

	it("keeps a PowerShell attachment draft out of a newly focused cmd pane", async () => {
		const handle = { ...makeHandle(), pathShell: "powershell" as const };
		const view = renderComposer(handle, "p1");
		uploadDroppedFileMock.mockResolvedValueOnce("C:/O'Brien & me.txt");
		const input = screen.getByTestId("terminal-composer-input");
		const clipboard = new DataTransfer();
		clipboard.items.add(new File(["text"], "report.txt"));
		const user = userEvent.setup();
		await user.click(input);
		await user.paste(clipboard);
		await waitFor(() => expect(input).toHaveValue("'C:/O''Brien & me.txt' "));
		view.rerender(<I18nProvider><TerminalComposer handle={{ ...handle, pathShell: "cmd" }} projectId="p1" /></I18nProvider>);
		await user.click(screen.getByRole("button", { name: /send/i }));
		expect(handle.submit).not.toHaveBeenCalled();
		expect(input).toHaveValue("'C:/O''Brien & me.txt' ");
	});

	it("uses the terminal submit transport and clears the input", async () => {
		const handle = makeHandle();
		renderComposer(handle);
		const input = screen.getByTestId("terminal-composer-input") as HTMLTextAreaElement;

		await userEvent.type(input, "run the tests");
		await userEvent.click(screen.getByRole("button", { name: /send/i }));

		expect(handle.submit).toHaveBeenCalledWith("run the tests");
		expect(handle.paste).not.toHaveBeenCalled();
		expect(handle.sendInput).not.toHaveBeenCalled();
		expect(input.value).toBe("");
	});

	it("Ctrl+Enter sends; plain Enter stays a newline", async () => {
		const handle = makeHandle();
		renderComposer(handle);
		const input = screen.getByTestId("terminal-composer-input") as HTMLTextAreaElement;

		await userEvent.type(input, "line one");
		await userEvent.keyboard("{Enter}");
		expect(handle.paste).not.toHaveBeenCalled();
		expect(input.value).toBe("line one\n");

		await userEvent.keyboard("{Control>}{Enter}{/Control}");
		expect(handle.submit).toHaveBeenCalledWith("line one\n");
		expect(handle.paste).not.toHaveBeenCalled();
		expect(handle.sendInput).not.toHaveBeenCalled();
	});

	it("shows an error toast and keeps the draft when a pasted-file upload fails", async () => {
		uploadDroppedFileMock.mockRejectedValue(new Error("File too large (max 100 MB)"));
		const handle = makeHandle();
		renderComposer(handle, "proj-1");
		const input = screen.getByTestId("terminal-composer-input") as HTMLTextAreaElement;

		await userEvent.type(input, "draft");
		const file = new File(["img"], "huge.png", { type: "image/png" });
		fireEvent.paste(input, { clipboardData: { files: [file], getData: () => "" } });

		await waitFor(() => expect(toast.error).toHaveBeenCalledOnce());
		expect(String(vi.mocked(toast.error).mock.calls[0][0])).toContain("File too large");
		expect(input.value).toBe("draft");
	});
});
