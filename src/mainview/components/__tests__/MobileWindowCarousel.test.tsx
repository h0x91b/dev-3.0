import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import MobileWindowCarousel from "../MobileWindowCarousel";
import { I18nProvider } from "../../i18n";
import { api } from "../../rpc";

vi.mock("../../rpc", () => ({
	api: {
		request: {
			tmuxWindowNavigate: vi.fn(),
		},
	},
}));

import type { TmuxWindowEntry } from "../../../shared/types";

function win(index: number, label: string, extra: Partial<TmuxWindowEntry> = {}): TmuxWindowEntry {
	return { windowId: `@${index}`, index, label, active: false, home: false, paneIds: [], panes: 1, sideBySide: false, activity: 0, bell: false, ...extra };
}
const THREE_WINDOWS = { windows: [win(1, "claude", { active: true, home: true }), win(2, "shell"), win(3, "logs")] };

function renderCarousel(onSwitch?: () => void, taskId = "task-1") {
	return render(
		<I18nProvider>
			<MobileWindowCarousel taskId={taskId} onSwitch={onSwitch}>
				<div data-testid="terminal-body">term</div>
			</MobileWindowCarousel>
		</I18nProvider>,
	);
}

describe("MobileWindowCarousel", () => {
	beforeEach(() => {
		vi.mocked(api.request.tmuxWindowNavigate).mockReset();
	});

	it("the dropdown lists named windows and jumps to one by its id (firing onSwitch)", async () => {
		vi.mocked(api.request.tmuxWindowNavigate).mockResolvedValue(THREE_WINDOWS);
		const onSwitch = vi.fn();
		renderCarousel(onSwitch);
		await waitFor(() => expect(screen.getByLabelText(/Switch window/)).toBeInTheDocument());

		await userEvent.click(screen.getByLabelText(/Switch window/));
		const options = screen.getAllByRole("option");
		expect(options).toHaveLength(3);
		expect(options[1]).toHaveTextContent("shell");

		await userEvent.click(screen.getByRole("option", { name: /logs/ }));
		expect(api.request.tmuxWindowNavigate).toHaveBeenCalledWith({ taskId: "task-1", windowId: "@3" });
		expect(onSwitch).toHaveBeenCalled();
	});
});
