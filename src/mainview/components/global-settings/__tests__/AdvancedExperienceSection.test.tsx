import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GlobalSettings } from "../../../../shared/types";
import { I18nProvider, type TFunction } from "../../../i18n";
import { setHiddenControlsForTests } from "../../../hidden-controls";
import AdvancedExperienceSection from "../AdvancedExperienceSection";

// Stub translator: return the key so assertions are stable and locale-agnostic.
// Interpolating stub: a key with params renders as `key|value`, so a test can
// prove the directory actually reaches the copy.
const t = Object.assign(
	(key: string, params?: Record<string, string | number>) =>
		params ? `${key}|${Object.values(params).join(",")}` : key,
	{
		plural: (key: string, count: number) => `${key}|${count}`,
	},
) as unknown as TFunction;

function renderSection(
	globalSettings: Partial<GlobalSettings>,
	freezeDiagnostics: { supported: boolean; running: boolean; directory: string } | null = {
		supported: true,
		running: false,
		directory: "/home/logs/freeze",
	},
	harnessTaskCount: number | null = null,
) {
	const onAgentTrafficToggle = vi.fn();
	const onTerminalBidiToggle = vi.fn();
	const onFreezeDiagnosticsToggle = vi.fn();
	const onOwnHarnessToggle = vi.fn();
	const onSimplifyModeToggle = vi.fn();
	render(
		<I18nProvider>
			<AdvancedExperienceSection
				t={t}
				globalSettings={globalSettings as GlobalSettings}
				freezeDiagnostics={freezeDiagnostics}
				harnessTaskCount={harnessTaskCount}
				onTerminalBidiToggle={onTerminalBidiToggle}
				onAgentTrafficToggle={onAgentTrafficToggle}
				onOwnHarnessToggle={onOwnHarnessToggle}
				onFreezeDiagnosticsToggle={onFreezeDiagnosticsToggle}
			/>
		</I18nProvider>,
	);
	return {
		onAgentTrafficToggle,
		onTerminalBidiToggle,
		onFreezeDiagnosticsToggle,
		onOwnHarnessToggle,
		onSimplifyModeToggle,
		ownHarnessToggle: screen.getByLabelText("settings.ownHarness"),
		toggle: screen.getByLabelText("settings.agentTraffic"),
		bidiToggle: screen.getByLabelText("settings.terminalBidi"),
		freezeToggle: screen.getByLabelText("settings.freezeDiagnostics"),
	};
}

beforeEach(() => {
	setHiddenControlsForTests([]);
});

describe("AdvancedExperienceSection — own harness", () => {
	it("is on with nothing stored, and one click asks for an explicit off", async () => {
		const { onOwnHarnessToggle, ownHarnessToggle } = renderSection({});
		expect(ownHarnessToggle.getAttribute("aria-checked")).toBe("true");
		await userEvent.click(ownHarnessToggle);
		expect(onOwnHarnessToggle).toHaveBeenCalledWith(false);
	});
});

