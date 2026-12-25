import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { GlobalSettings } from "../../shared/types";
import AdvancedExperienceSection from "../components/global-settings/AdvancedExperienceSection";
import { I18nProvider, type TFunction } from "../i18n";

vi.mock("../../shared/build-info.generated", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../shared/build-info.generated")>()),
	BUILD_CHANNEL: "canary",
}));

const t = Object.assign((key: string) => key, { plural: (key: string) => key }) as unknown as TFunction;

function renderToggle(settings: Partial<GlobalSettings>) {
	const onOwnHarnessToggle = vi.fn();
	render(
		<I18nProvider>
			<AdvancedExperienceSection
				t={t}
				globalSettings={settings as GlobalSettings}
				freezeDiagnostics={null}
				onTerminalBidiToggle={vi.fn()}
				onAgentTrafficToggle={vi.fn()}
				onOwnHarnessToggle={onOwnHarnessToggle}
				onFreezeDiagnosticsToggle={vi.fn()}
			/>
		</I18nProvider>,
	);
	return { onOwnHarnessToggle, toggle: screen.getByLabelText("settings.ownHarness") };
}

describe("dev3 Agent settings in a Canary build", () => {
	it("shows the switch on with nothing stored, and one click asks for an explicit off", async () => {
		const { onOwnHarnessToggle, toggle } = renderToggle({});
		expect(toggle.getAttribute("aria-checked")).toBe("true");
		await userEvent.click(toggle);
		expect(onOwnHarnessToggle).toHaveBeenCalledWith(false);
	});
});
