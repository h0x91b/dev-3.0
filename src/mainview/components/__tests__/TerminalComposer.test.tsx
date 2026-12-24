import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import TerminalComposer, { type TerminalComposerApi } from "../TerminalComposer";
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

function installVisualViewport(initialHeight: number) {
	let height = initialHeight;
	const viewport = new EventTarget() as VisualViewport;
	const descriptor = Object.getOwnPropertyDescriptor(window, "visualViewport");
	Object.defineProperty(viewport, "height", {
		configurable: true,
		get: () => height,
	});
	Object.defineProperty(window, "visualViewport", {
		configurable: true,
		value: viewport,
	});
	restoreVisualViewport = () => {
		if (descriptor) Object.defineProperty(window, "visualViewport", descriptor);
		else Reflect.deleteProperty(window, "visualViewport");
	};

	return {
		resize(nextHeight: number) {
			height = nextHeight;
			viewport.dispatchEvent(new Event("resize"));
		},
	};
}

function makeHandle(): TerminalHandle {
	return {
		sendInput: vi.fn(),
		paste: vi.fn(),
		submit: vi.fn(),
		focus: vi.fn(),
		blur: vi.fn(),
	claimWriter: vi.fn(),
		scrollToBottom: vi.fn(),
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

	it("Insert pastes without Enter", async () => {
		const handle = makeHandle();
		renderComposer(handle);
		const input = screen.getByTestId("terminal-composer-input") as HTMLTextAreaElement;

		await userEvent.type(input, "partial command");
		await userEvent.click(screen.getByRole("button", { name: /insert without enter/i }));

		expect(handle.paste).toHaveBeenCalledWith("partial command");
		expect(handle.sendInput).not.toHaveBeenCalled();
		expect(input.value).toBe("");
	});

	it("Send is disabled while the input is empty", () => {
		const handle = makeHandle();
		renderComposer(handle);

		expect(screen.getByRole("button", { name: /send/i })).toBeDisabled();
		expect(screen.getByRole("button", { name: /insert without enter/i })).toBeDisabled();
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

	it("marks <html data-composer-focused> while focused and clears it on blur", async () => {
		const handle = makeHandle();
		renderComposer(handle);
		const input = screen.getByTestId("terminal-composer-input");

		await userEvent.click(input);
		expect(document.documentElement.dataset.composerFocused).toBe("true");

		(input as HTMLTextAreaElement).blur();
		expect(document.documentElement.dataset.composerFocused).toBeUndefined();
	});

	it("restores chrome when Android closes the keyboard without blurring the textarea", async () => {
		const viewport = installVisualViewport(900);
		const handle = makeHandle();
		renderComposer(handle);
		const input = screen.getByTestId("terminal-composer-input");

		await userEvent.click(input);
		viewport.resize(450);
		expect(document.documentElement.dataset.composerFocused).toBe("true");

		viewport.resize(900);
		expect(document.activeElement).toBe(input);
		expect(document.documentElement.dataset.composerFocused).toBeUndefined();
	});

	it("clears the focus marker on unmount", async () => {
		const handle = makeHandle();
		const { unmount } = renderComposer(handle);
		await userEvent.click(screen.getByTestId("terminal-composer-input"));
		expect(document.documentElement.dataset.composerFocused).toBe("true");

		unmount();
		expect(document.documentElement.dataset.composerFocused).toBeUndefined();
	});

	it("expand toggles the full-surface editor and keeps the same textarea element", async () => {
		const handle = makeHandle();
		renderComposer(handle);
		const input = screen.getByTestId("terminal-composer-input");
		const before = input;

		await userEvent.click(screen.getByRole("button", { name: /expand editor/i }));
		expect(screen.getByTestId("terminal-composer").className).toContain("absolute");
		// Same DOM node — focus (and the mobile keyboard) survives the flip.
		expect(screen.getByTestId("terminal-composer-input")).toBe(before);

		await userEvent.click(screen.getByRole("button", { name: /collapse editor/i }));
		expect(screen.getByTestId("terminal-composer").className).not.toContain("absolute");
	});

	it("uploads files pasted into the textarea instead of inserting raw data", async () => {
		uploadDroppedFileMock.mockResolvedValue("/wt/uploads/upload-2-beef-paste.png");
		const handle = makeHandle();
		renderComposer(handle, "proj-1");
		const input = screen.getByTestId("terminal-composer-input") as HTMLTextAreaElement;

		// userEvent.paste cannot carry files; dispatch a ClipboardEvent with a file payload.
		const file = new File(["img"], "paste.png", { type: "image/png" });
		fireEvent.paste(input, { clipboardData: { files: [file], getData: () => "" } });

		await waitFor(() => expect(input.value).toBe("/wt/uploads/upload-2-beef-paste.png "));
		expect(uploadDroppedFileMock).toHaveBeenCalledWith("proj-1", file);
	});

	it("escapes spaces in pasted-file paths and appends after existing draft text", async () => {
		uploadDroppedFileMock.mockResolvedValue("/wt/uploads/upload-1-abcd-my shot.png");
		const handle = makeHandle();
		renderComposer(handle, "proj-1");
		const input = screen.getByTestId("terminal-composer-input") as HTMLTextAreaElement;

		await userEvent.type(input, "look at this");
		const file = new File(["img"], "my shot.png", { type: "image/png" });
		fireEvent.paste(input, { clipboardData: { files: [file], getData: () => "" } });

		await waitFor(() =>
			expect(input.value).toBe("look at this /wt/uploads/upload-1-abcd-my\\ shot.png "),
		);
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

	it("exposes appendPaths through apiRef for the host attach flow", async () => {
		const handle = makeHandle();
		const apiRef = { current: null as TerminalComposerApi | null };
		render(
			<I18nProvider>
				<TerminalComposer handle={handle} projectId="proj-1" apiRef={apiRef} />
			</I18nProvider>,
		);
		const input = screen.getByTestId("terminal-composer-input") as HTMLTextAreaElement;

		expect(apiRef.current).not.toBeNull();
		act(() => apiRef.current?.appendPaths(["/wt/uploads/a.png", "/wt/uploads/b.png"]));
		expect(input.value).toBe("/wt/uploads/a.png /wt/uploads/b.png ");
	});

	it("sending from expanded mode collapses back to the bar", async () => {
		const handle = makeHandle();
		renderComposer(handle);
		await userEvent.type(screen.getByTestId("terminal-composer-input"), "long prompt");
		await userEvent.click(screen.getByRole("button", { name: /expand editor/i }));
		await userEvent.click(screen.getByRole("button", { name: /send/i }));

		expect(handle.submit).toHaveBeenCalledWith("long prompt");
		expect(screen.getByTestId("terminal-composer").className).not.toContain("absolute");
	});
});
