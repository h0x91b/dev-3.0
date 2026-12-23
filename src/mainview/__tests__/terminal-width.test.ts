import { createSplitTree, splitPane } from "../../shared/split-tree";
import { getCachedGlobalSettings, syncGlobalSettingsCache } from "../global-settings-cache";
import { api } from "../rpc";
import {
	_resetTerminalWidthForTests,
	hasSideBySideSplit,
	lastKnownSideBySide,
	limitedSheetWidth,
	NO_CHROME,
	rememberSideBySide,
	saveTerminalFullWidth,
	terminalWidthState,
	useTerminalFullWidth,
} from "../terminal-width";
import { act, renderHook } from "@testing-library/react";

vi.mock("../rpc", () => ({ api: { request: { saveGlobalSettings: vi.fn(), getGlobalSettings: vi.fn() } }, isElectrobun: false }));
vi.mock("../toast", () => ({ toast: { error: vi.fn() } }));

const NATIVE = { gap: 0.003, paneBorder: 2 };
const NATIVE_ZOOMED = { gap: 0, paneBorder: 2 };
const base = { fullWidth: false, sideBySide: false, foreignGrid: false, cellWidth: 8, areaWidth: 3000, chrome: NO_CHROME };

describe("terminalWidthState", () => {
	it("limits a wide area and offers the toggle", () => {
		expect(terminalWidthState(base)).toEqual({ toggleable: true, sheetWidth: limitedSheetWidth(8, NO_CHROME) });
	});

	it("keeps full width with the button when the preference says so", () => {
		expect(terminalWidthState({ ...base, fullWidth: true })).toEqual({ toggleable: true, sheetWidth: null });
	});

	it.each([
		["panes side by side", { sideBySide: true }],
		["a foreign grid", { foreignGrid: true }],
		["no cell width yet", { cellWidth: null }],
		["an unmeasured area", { areaWidth: null }],
		["an area of exactly 130 columns", { areaWidth: 1040 }],
		["a narrow area", { areaWidth: 700 }],
	])("is full width without a button for %s", (_name, patch) => {
		expect(terminalWidthState({ ...base, ...patch })).toEqual({ toggleable: false, sheetWidth: null });
	});

	it("limits from the 131st column on", () => {
		expect(terminalWidthState({ ...base, areaWidth: 1048 }).toggleable).toBe(true);
	});

	it("counts columns from the whole-pixel width the fit measures", () => {
		// 1053 px leaves a native tile 1047.84 px, which clientWidth reads as 1048: 131 columns.
		expect(terminalWidthState({ ...base, areaWidth: 1053, chrome: { gap: 0.003, paneBorder: 2 } }).toggleable).toBe(true);
	});
});

describe("limitedSheetWidth", () => {
	const cells = [4.8, 7, 7.2, 7.8, 8, 8.4, 8.5, 9.6, 10.8, 13.2, 16.8];
	/** The canvas container's integer width inside a sheet, as the fit reads it. */
	const columns = (container: number, cell: number) => Math.floor(container / cell);

	it.each(cells)("gives exactly 130 tmux columns at a %s px cell", (cell) => {
		expect(columns(limitedSheetWidth(cell, NO_CHROME) - 1, cell)).toBe(130);
	});

	it.each(cells)("gives exactly 130 columns in a native tile at a %s px cell", (cell) => {
		const area = limitedSheetWidth(cell, NATIVE) - 1;
		const tile = area * (1 - NATIVE.gap) - NATIVE.paneBorder;
		// Pixel snapping may round the tile either way.
		expect(columns(Math.floor(tile), cell)).toBe(130);
		expect(columns(Math.ceil(tile), cell)).toBe(130);
		expect(columns(limitedSheetWidth(cell, NATIVE_ZOOMED) - 1 - 2, cell)).toBe(130);
	});
});

describe("side by side", () => {
	it("finds a left-right split at any depth, and ignores zoom", () => {
		const single = createSplitTree();
		const stacked = splitPane(single, "pane-1", "vertical");
		const nested = splitPane(stacked, "pane-2", "horizontal");
		expect(hasSideBySideSplit(single.root)).toBe(false);
		expect(hasSideBySideSplit(stacked.root)).toBe(false);
		expect(hasSideBySideSplit(splitPane(single, "pane-1", "horizontal").root)).toBe(true);
		expect(hasSideBySideSplit(nested.root)).toBe(true);
		expect(hasSideBySideSplit({ ...nested, zoomedPaneId: "pane-1" }.root)).toBe(true);
	});

	it("remembers a task's last reading until the next one lands", () => {
		_resetTerminalWidthForTests();
		expect(lastKnownSideBySide("a")).toBe(false);
		rememberSideBySide("a", true);
		expect(lastKnownSideBySide("a")).toBe(true);
		expect(lastKnownSideBySide("b")).toBe(false);
	});
});

describe("saveTerminalFullWidth", () => {
	beforeEach(() => {
		_resetTerminalWidthForTests();
		syncGlobalSettingsCache({} as never);
		vi.mocked(api.request.saveGlobalSettings).mockReset();
	});

	it("writes the preference into the whole settings object", async () => {
		const { result } = renderHook(() => useTerminalFullWidth());
		await act(() => saveTerminalFullWidth(true));
		expect(result.current).toBe(true);
		expect(api.request.saveGlobalSettings).toHaveBeenCalledWith({ terminalFullWidth: true });
		await act(() => saveTerminalFullWidth(false));
		expect(getCachedGlobalSettings()?.terminalFullWidth).toBeUndefined();
	});

	it("goes back to what is stored, not to the opposite of the request", async () => {
		vi.mocked(api.request.saveGlobalSettings).mockRejectedValue(new Error("nope"));
		const { result } = renderHook(() => useTerminalFullWidth());
		await act(() => saveTerminalFullWidth(false));
		expect(result.current).toBe(false);
	});

	it("rolls back when the save fails", async () => {
		vi.mocked(api.request.saveGlobalSettings).mockRejectedValue(new Error("nope"));
		const { result } = renderHook(() => useTerminalFullWidth());
		await act(() => saveTerminalFullWidth(true));
		expect(result.current).toBe(false);
	});
});
