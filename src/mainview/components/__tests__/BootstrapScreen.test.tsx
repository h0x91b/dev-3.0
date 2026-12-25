import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import BootstrapScreen from "../BootstrapScreen";
import { I18nProvider } from "../../i18n";
import { __resetDiagnosticsForTests } from "../../diagnostics";

function renderScreen(props: Partial<Parameters<typeof BootstrapScreen>[0]> = {}) {
	const onRetry = props.onRetry ?? vi.fn();
	render(
		<I18nProvider>
			<BootstrapScreen phase={props.phase ?? "connecting"} onRetry={onRetry} stuckAfterMs={props.stuckAfterMs ?? 20} />
		</I18nProvider>,
	);
	return { onRetry };
}

beforeEach(() => {
	__resetDiagnosticsForTests();
});

describe("BootstrapScreen", () => {
	it("calls onRetry when Retry is clicked", async () => {
		const user = userEvent.setup();
		const { onRetry } = renderScreen({ phase: "connecting", stuckAfterMs: 10 });
		const retry = await screen.findByRole("button", { name: "Retry" });
		await user.click(retry);
		expect(onRetry).toHaveBeenCalledTimes(1);
	});
});
