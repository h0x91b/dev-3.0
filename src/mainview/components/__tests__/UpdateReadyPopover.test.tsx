import { render, screen } from "@testing-library/react";
import UpdateReadyPopover from "../UpdateReadyPopover";
import { I18nProvider } from "../../i18n";
import type { UpdateChangelog } from "../../../shared/types";

const CHANGELOG: UpdateChangelog = { features: ["A", "B"], featureCount: 2, fixCount: 1 };

function renderPopover(preview: boolean, version = "1.2.3") {
	return render(
		<I18nProvider>
			<UpdateReadyPopover
				version={version}
				changelog={CHANGELOG}
				restarting={false}
				onRestart={() => {}}
				onSeeAllChanges={() => {}}
				preview={preview}
			/>
		</I18nProvider>,
	);
}

describe("UpdateReadyPopover", () => {
	it("real popover (non-preview) shows only a functional Restart, no Postpone", () => {
		renderPopover(false);
		const restart = screen.getByRole("button", { name: "Restart to Update" });
		expect((restart as HTMLButtonElement).disabled).toBe(false);
		expect(screen.queryByRole("button", { name: "Postpone" })).toBeNull();
	});
});

describe("UpdateReadyPopover — restart context", () => {
	function renderWith(props: { workingTasks?: number; interruptsTerminals?: boolean; keepsRemoteLink?: boolean }) {
		return render(
			<I18nProvider>
				<UpdateReadyPopover
					version="1.45.2"
					changelog={CHANGELOG}
					restarting={false}
					onRestart={() => {}}
					onSeeAllChanges={() => {}}
					{...props}
				/>
			</I18nProvider>,
		);
	}

	it("warns that a headless restart can interrupt terminal agents but leaves the explicit action enabled", () => {
		renderWith({ workingTasks: 3, interruptsTerminals: true });
		expect(screen.getByText(/3 terminal agents are working/)).toBeInTheDocument();
		expect(screen.getByText(/can interrupt them/)).toBeInTheDocument();
		const restart = screen.getByRole("button", { name: "Restart to Update" });
		expect((restart as HTMLButtonElement).disabled).toBe(false);
	});
});
