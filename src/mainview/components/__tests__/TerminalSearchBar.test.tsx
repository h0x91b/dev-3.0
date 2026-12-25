import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Terminal } from "ghostty-web";
import TerminalSearchBar from "../TerminalSearchBar";
import { I18nProvider } from "../../i18n";
import { api } from "../../rpc";

vi.mock("../../rpc", () => ({
	api: {
		request: {
			tmuxSearchUpdate: vi.fn(),
			tmuxSearchStep: vi.fn(),
			tmuxSearchCancel: vi.fn(),
		},
	},
}));

function renderBar(onClose = vi.fn(), onPaneResolved = vi.fn()) {
	const view = render(
		<I18nProvider>
			<TerminalSearchBar taskId="task-1" onClose={onClose} onPaneResolved={onPaneResolved} />
		</I18nProvider>,
	);
	return { view, onClose, onPaneResolved };
}

describe("TerminalSearchBar", () => {
	beforeEach(() => {
		vi.mocked(api.request.tmuxSearchUpdate).mockReset().mockResolvedValue({ paneId: "%1", matches: 3 });
		vi.mocked(api.request.tmuxSearchStep).mockReset().mockResolvedValue({ matches: 3 });
		vi.mocked(api.request.tmuxSearchCancel).mockReset().mockResolvedValue(undefined);
	});

	it("sends the debounced query and shows the match count", async () => {
		renderBar();
		await userEvent.type(screen.getByLabelText("Search terminal…"), "needle");
		await waitFor(() =>
			expect(api.request.tmuxSearchUpdate).toHaveBeenCalledWith({
				taskId: "task-1",
				query: "needle",
				paneId: undefined,
			}),
		);
		await screen.findByText("3");
	});

	it("pins later updates to the pane resolved by the first one", async () => {
		renderBar();
		const input = screen.getByLabelText("Search terminal…");
		await userEvent.type(input, "aa");
		await waitFor(() => expect(api.request.tmuxSearchUpdate).toHaveBeenCalled());
		await userEvent.type(input, "b", { delay: 200 });
		await waitFor(() => {
			const calls = vi.mocked(api.request.tmuxSearchUpdate).mock.calls;
			expect(calls[calls.length - 1][0]).toMatchObject({ paneId: "%1", query: "aab" });
		});
	});

	it("cancels copy-mode in the pinned pane on unmount", async () => {
		const { view } = renderBar();
		await userEvent.type(screen.getByLabelText("Search terminal…"), "needle");
		await screen.findByText("3");
		view.unmount();
		expect(api.request.tmuxSearchCancel).toHaveBeenCalledWith({ taskId: "task-1", paneId: "%1" });
	});

	describe("native backend (term prop)", () => {
		// 10 scrollback rows + 4 screen rows; "needle" on rows 2, 5 and 11.
		const rows = 4;
		let lines: string[];
		beforeEach(() => {
			lines = Array.from({ length: 14 }, (_, y) => ([2, 5, 11].includes(y) ? `x needle ${y}` : `line ${y}`));
		});
		function fakeTerm() {
			const getLine = vi.fn((y: number) => ({
				length: lines[y].length,
				getCell: (x: number) => ({ getChars: () => lines[y][x], getWidth: () => 1 }),
			}));
			return {
				rows,
				buffer: {
					active: {
						length: lines.length,
						getLine,
					},
				},
				scrollToLine: vi.fn(),
				select: vi.fn(),
				clearSelection: vi.fn(),
			};
		}
		function renderNative(term = fakeTerm()) {
			const onClose = vi.fn();
			const onHighlightChange = vi.fn();
			const view = render(
				<I18nProvider>
					<TerminalSearchBar taskId="task-1" onClose={onClose} term={term as unknown as Terminal} onHighlightChange={onHighlightChange} />
				</I18nProvider>,
			);
			return { term, view, onClose, onHighlightChange };
		}

		it("shows the match count and starts at the newest match without any tmux call", async () => {
			const { term } = renderNative();
			await userEvent.type(screen.getByLabelText("Search terminal…"), "needle");
			await screen.findByText("3");
			// Newest match: row 11 (scrollback 10 → anchor 10, viewport row 1).
			await waitFor(() => expect(term.select).toHaveBeenLastCalledWith(2, 1, 6));
			// Scroll to the anchor, select, then scroll the match into view — in that order.
			const [first, second] = term.scrollToLine.mock.invocationCallOrder.slice(-2);
			expect(first).toBeLessThan(term.select.mock.invocationCallOrder[0]);
			expect(term.select.mock.invocationCallOrder[0]).toBeLessThan(second);
			// Reveal: top row = 11 - 2 = 9, viewportY = 10 - 9 = 1.
			expect(term.scrollToLine).toHaveBeenLastCalledWith(1);
			expect(api.request.tmuxSearchUpdate).not.toHaveBeenCalled();
			expect(api.request.tmuxSearchStep).not.toHaveBeenCalled();
		});
	});
});
