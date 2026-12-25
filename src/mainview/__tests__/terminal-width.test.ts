import { syncGlobalSettingsCache } from "../global-settings-cache";
import { api } from "../rpc";
import { _resetTerminalWidthForTests, limitedSheetWidth, NO_CHROME, saveTerminalFullWidth, terminalWidthState, useTerminalFullWidth } from "../terminal-width";
import { act, renderHook } from "@testing-library/react";

vi.mock("../rpc", () => ({ api: { request: { saveGlobalSettings: vi.fn(), getGlobalSettings: vi.fn() } }, isElectrobun: false }));
vi.mock("../toast", () => ({ toast: { error: vi.fn() } }));

const base = { fullWidth: false, sideBySide: false, foreignGrid: false, cellWidth: 8, areaWidth: 3000, chrome: NO_CHROME };

describe("terminalWidthState", () => {
	it("limits a wide area and offers the toggle", () => {
		expect(terminalWidthState(base)).toEqual({ toggleable: true, sheetWidth: limitedSheetWidth(8, NO_CHROME) });
	});
});

describe("limitedSheetWidth", () => {
	const cells = [7, 8.4, 16.8];
	/** The canvas container's integer width inside a sheet, as the fit reads it. */
	const columns = (container: number, cell: number) => Math.floor(container / cell);

	it.each(cells)("gives exactly 130 tmux columns at a %s px cell", (cell) => {
		expect(columns(limitedSheetWidth(cell, NO_CHROME) - 1, cell)).toBe(130);
	});
});

describe("saveTerminalFullWidth", () => {
	beforeEach(() => {
		_resetTerminalWidthForTests();
		syncGlobalSettingsCache({} as never);
		vi.mocked(api.request.saveGlobalSettings).mockReset();
	});

	it("rolls back when the save fails", async () => {
		vi.mocked(api.request.saveGlobalSettings).mockRejectedValue(new Error("nope"));
		const { result } = renderHook(() => useTerminalFullWidth());
		await act(() => saveTerminalFullWidth(true));
		expect(result.current).toBe(false);
	});
});
