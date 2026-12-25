import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import TerminalBackendSetting from "../global-settings/TerminalBackendSetting";
import { I18nProvider, useT, type TFunction } from "../../i18n";
import type { NativeTerminalAvailability } from "../../../shared/types";
import type { TerminalBackendIdentity } from "../../../shared/terminal-backend-identity";

const AVAILABLE: NativeTerminalAvailability = { available: true, tmuxSupported: true, diagnostics: [] };

function Harness({
	value,
	availability,
	onChange,
}: {
	value: TerminalBackendIdentity | undefined;
	availability: NativeTerminalAvailability | null;
	onChange: (backend: TerminalBackendIdentity) => void;
}) {
	const t: TFunction = useT();
	return <TerminalBackendSetting t={t} value={value} availability={availability} onChange={onChange} />;
}

function setup(
	value: TerminalBackendIdentity | undefined,
	availability: NativeTerminalAvailability | null = AVAILABLE,
) {
	const onChange = vi.fn();
	render(
		<I18nProvider>
			<Harness value={value} availability={availability} onChange={onChange} />
		</I18nProvider>,
	);
	return { onChange };
}

const tmuxOption = () => screen.getByRole("radio", { name: /^tmux \(current default\)/ });
const nativeOption = () => screen.getByRole("radio", { name: /^Native terminal \(experimental\)/ });

describe("TerminalBackendSetting", () => {
	it("reports the chosen backend upward", async () => {
		const { onChange } = setup(undefined);
		await userEvent.click(nativeOption());
		expect(onChange).toHaveBeenCalledWith("native");
	});

	it("selects native and disables tmux on a host with no tmux runtime", () => {
		setup(undefined, { available: true, tmuxSupported: false, diagnostics: [] });
		expect(nativeOption()).toHaveAttribute("aria-checked", "true");
		expect(tmuxOption()).toBeDisabled();
		expect(screen.getByText(/does not run on Windows/i)).toBeInTheDocument();
	});
});
