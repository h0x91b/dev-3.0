import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nProvider } from "../../i18n";
import PreventSleepToggle from "../PreventSleepToggle";

vi.mock("../../rpc", () => ({
	api: {
		request: {
			getPreventSleepState: vi.fn(),
			setPreventSleep: vi.fn(),
		},
	},
}));

import { api } from "../../rpc";

const mockedApi = vi.mocked(api, true);

function renderToggle() {
	return render(
		<I18nProvider>
			<PreventSleepToggle />
		</I18nProvider>,
	);
}

describe("PreventSleepToggle", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("is locked and does not toggle while forced by remote access", async () => {
		mockedApi.request.getPreventSleepState.mockResolvedValue({ enabled: false, available: true, forcedByRemote: true });
		renderToggle();

		const button = await screen.findByRole("button");
		expect(button).toHaveAttribute("aria-disabled", "true");
		expect(button).toHaveAttribute("aria-pressed", "true");

		await userEvent.click(button);
		expect(mockedApi.request.setPreventSleep).not.toHaveBeenCalled();
	});
});
