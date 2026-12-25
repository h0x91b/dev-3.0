import { fireEvent, render, screen } from "@testing-library/react";
import BoardLoadFailed from "../BoardLoadFailed";
import { hasLoadedExtensions, restartWithExtensionsOff } from "../../plugins/runtime";

vi.mock("../../plugins/runtime", () => ({
	hasLoadedExtensions: vi.fn(() => false),
	restartWithExtensionsOff: vi.fn(async () => {}),
}));
vi.mock("../../hooks/useDiagnostics", () => ({ useRpcStatus: () => "connected" }));
vi.mock("../../i18n", () => ({ useT: () => ((key: string) => key) }));

describe("BoardLoadFailed — extensions escape", () => {
	it("offers Restart with extensions off when an extension may be the cause", () => {
		vi.mocked(hasLoadedExtensions).mockReturnValue(true);
		render(<BoardLoadFailed onRetry={vi.fn()} />);
		fireEvent.click(screen.getByTestId("restart-without-extensions"));
		expect(restartWithExtensionsOff).toHaveBeenCalledTimes(1);
	});
});
