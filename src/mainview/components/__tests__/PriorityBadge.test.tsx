import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi } from "vitest";
import PriorityBadge from "../PriorityBadge";
import { I18nProvider } from "../../i18n";

function renderBadge(props: Parameters<typeof PriorityBadge>[0]) {
	return render(
		<I18nProvider>
			<PriorityBadge {...props} />
		</I18nProvider>,
	);
}

describe("PriorityBadge", () => {
	it("opens the picker and fires onChange with the chosen level", async () => {
		const onChange = vi.fn();
		const user = userEvent.setup();
		renderBadge({ priority: "P2", onChange });

		await user.click(screen.getByRole("button", { name: /Priority P2/ }));

		const menu = await screen.findByRole("menu");
		await user.click(within(menu).getByRole("menuitemradio", { name: /P0/ }));

		expect(onChange).toHaveBeenCalledWith("P0");
	});
});

