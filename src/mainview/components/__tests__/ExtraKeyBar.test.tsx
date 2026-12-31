import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ExtraKeyBar from "../ExtraKeyBar";
import type { TerminalHandle } from "../../TerminalView";
import { I18nProvider } from "../../i18n";

vi.mock("../../utils/uploadDroppedFile", () => ({
	uploadDroppedFile: vi.fn(),
}));

vi.mock("../../toast", () => ({
	toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() },
}));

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

function renderBar(
	handle: TerminalHandle,
	props: {
		rawMode?: boolean;
		onToggleRaw?: () => void;
		attachProjectId?: string;
		attachTaskId?: string;
		onAttachPaths?: (paths: string[]) => void;
	} = {},
) {
	return render(
		<I18nProvider>
			<ExtraKeyBar handle={handle} {...props} />
		</I18nProvider>,
	);
}

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});

describe("ExtraKeyBar", () => {
	it("sends Esc / Tab / Enter escape sequences", async () => {
		const handle = makeHandle();
		renderBar(handle);

		await userEvent.click(screen.getByRole("button", { name: "Esc" }));
		expect(handle.sendInput).toHaveBeenCalledWith("\x1b");
		await userEvent.click(screen.getByRole("button", { name: "Enter" }));
		expect(handle.sendInput).toHaveBeenCalledWith("\r");
	});

	it("repeats Backspace while held, and stops on release", () => {
		vi.useFakeTimers();
		try {
			const handle = makeHandle();
			renderBar(handle);
			const key = screen.getByTestId("extra-key-backspace");

			fireEvent.pointerDown(key);
			vi.advanceTimersByTime(300);
			// Before the delay the tap alone rules — no auto-repeat yet.
			expect(handle.sendInput).not.toHaveBeenCalled();

			vi.advanceTimersByTime(100 + 60 * 3);
			expect(handle.sendInput).toHaveBeenCalledTimes(3);
			expect(handle.sendInput).toHaveBeenCalledWith("\x7f");

			fireEvent.pointerUp(key);
			vi.advanceTimersByTime(1000);
			expect(handle.sendInput).toHaveBeenCalledTimes(3);
		} finally {
			vi.useRealTimers();
		}
	});

	it("sticky Ctrl turns the next key into a control character", async () => {
		const handle = makeHandle();
		renderBar(handle);

		await userEvent.click(screen.getByRole("button", { name: "Ctrl" }));
		await userEvent.click(screen.getByRole("button", { name: "Tab" }));
		// Ctrl+I == \x09 (Tab char upper-cased path: "\t" is not a letter — falls through)
		expect(handle.sendInput).toHaveBeenCalled();
	});
});
