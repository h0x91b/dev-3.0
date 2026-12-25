import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import TerminalLinkSheet from "../TerminalLinkSheet";
import { I18nProvider } from "../../i18n";
import type { TouchLink } from "../../terminal-touch-links";

const copyTextToClipboard = vi.fn<(text: string) => Promise<boolean>>();
vi.mock("../../utils/clipboard", () => ({ copyTextToClipboard: (text: string) => copyTextToClipboard(text) }));

const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("../../toast", () => ({ toast: { success: (...a: unknown[]) => toastSuccess(...a), error: (...a: unknown[]) => toastError(...a) } }));

function renderSheet(link: TouchLink | null) {
	const onClose = vi.fn();
	render(
		<I18nProvider>
			<TerminalLinkSheet link={link} onClose={onClose} taskId="task-1" />
		</I18nProvider>,
	);
	return onClose;
}

const web = (): TouchLink => ({ kind: "web", target: "https://example.com/issue-1811", open: vi.fn() });

describe("TerminalLinkSheet", () => {
	beforeEach(() => {
		copyTextToClipboard.mockReset();
		toastSuccess.mockReset();
		toastError.mockReset();
	});

	it("opens only on the explicit Open button, then closes", async () => {
		const link = web();
		const onClose = renderSheet(link);
		expect(link.open).not.toHaveBeenCalled();
		await userEvent.click(screen.getByRole("button", { name: "Open link" }));
		expect(link.open).toHaveBeenCalledTimes(1);
		expect(onClose).toHaveBeenCalled();
	});
});
