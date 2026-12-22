import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../../i18n";
import { ComposerUsageMeter } from "../ComposerUsageMeter";
import HarnessSettingsChip, { type SettingsChipOpen } from "../HarnessSettingsChip";

afterEach(cleanup);

const meter = (openSignal: number) => (
	<I18nProvider>
		<ComposerUsageMeter usage={null} usageError={null} contextWindow={undefined} onOpen={vi.fn()} openSignal={openSignal} />
	</I18nProvider>
);

const chip = (open: SettingsChipOpen | null) => (
	<I18nProvider>
		<HarnessSettingsChip
			account={null}
			choice={{ accountId: "acc-1", model: { provider: "fake", id: "fake-markdown" }, thinkingLevel: null }}
			accounts={[]}
			onAccount={vi.fn()}
			models={null}
			modelsFailed={false}
			running={false}
			disabled={false}
			onOpen={vi.fn()}
			onMode={vi.fn()}
			onModel={vi.fn()}
			onThinkingLevel={vi.fn()}
			open={open}
		/>
	</I18nProvider>
);

// The composer keeps the open counters while the row holding the meter and chip comes and goes (review 2707 nit 1).
describe("a composer control that mounts again after /usage or /model", () => {
	it("keeps the usage meter's panel closed until the next /usage", async () => {
		const { rerender } = render(meter(1));
		const trigger = screen.getByTestId("harness-usage-meter");
		expect(trigger).toHaveAttribute("aria-expanded", "false");
		rerender(meter(2));
		await waitFor(() => expect(trigger).toHaveAttribute("aria-expanded", "true"));
	});

	it("keeps the settings chip's panel closed until the next /model", async () => {
		const { rerender } = render(chip({ view: "model", n: 1 }));
		const trigger = screen.getByTestId("harness-settings-chip");
		expect(trigger).toHaveAttribute("aria-expanded", "false");
		rerender(chip({ view: "model", n: 2 }));
		await waitFor(() => expect(trigger).toHaveAttribute("aria-expanded", "true"));
	});
});
