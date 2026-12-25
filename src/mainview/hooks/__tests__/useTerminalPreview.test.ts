import { act, renderHook } from "@testing-library/react";
import { useTerminalPreview } from "../useTerminalPreview";

vi.mock("../../utils/ansi-to-html", () => ({ ansiToHtml: (s: string) => s }));

vi.mock("../../rpc", () => ({
	api: {
		request: {
			getTerminalPreview: vi.fn().mockResolvedValue("hello"),
		},
	},
}));

import { api } from "../../rpc";

const mockedApi = vi.mocked(api, true);

function makeAnchor() {
	const el = document.createElement("div");
	document.body.appendChild(el);
	return el;
}

describe("useTerminalPreview — poll lifecycle", () => {
	const get = mockedApi.request.getTerminalPreview;
	const advance = (ms: number) =>
		act(async () => {
			await vi.advanceTimersByTimeAsync(ms);
		});

	beforeEach(() => {
		vi.clearAllMocks();
		vi.useFakeTimers();
		get.mockImplementation(async ({ taskId }: { taskId: string }) => `screen-${taskId}`);
	});

	afterEach(() => {
		vi.useRealTimers();
		document.body.innerHTML = "";
	});

	it("re-entering the same card keeps a single poll and close stops it", async () => {
		const { result } = renderHook(() => useTerminalPreview());
		const anchor = makeAnchor();
		act(() => result.current.handlers.onMouseEnter("t1", anchor));
		await advance(500);
		act(() => result.current.handlers.onMouseLeave());
		act(() => result.current.handlers.onMouseEnter("t1", anchor));
		await advance(500);
		get.mockClear();
		await advance(3000);
		expect(get).toHaveBeenCalledTimes(3);
		act(() => result.current.close());
		get.mockClear();
		await advance(3000);
		expect(get).not.toHaveBeenCalled();
	});

	it("leaving while the first capture is in flight writes no state and stops polling", async () => {
		let resolveFirst: (v: string) => void = () => {};
		get.mockImplementationOnce(() => new Promise<string>((r) => { resolveFirst = r; }));
		const { result } = renderHook(() => useTerminalPreview());
		act(() => result.current.handlers.onMouseEnter("t1", makeAnchor()));
		await advance(500);
		act(() => result.current.handlers.onMouseLeave());
		await advance(300);
		expect(result.current.state.open).toBe(false);
		await act(async () => resolveFirst("late"));
		expect(result.current.state.html).toBeNull();
		expect(result.current.state.open).toBe(false);
		get.mockClear();
		await advance(3000);
		expect(get).not.toHaveBeenCalled();
	});

	it("switching A to B while A's first capture is in flight never shows A in B and polls only B", async () => {
		let resolveA: (v: string) => void = () => {};
		get.mockImplementationOnce(() => new Promise<string>((r) => { resolveA = r; }));
		const { result } = renderHook(() => useTerminalPreview());
		act(() => result.current.handlers.onMouseEnter("A", makeAnchor()));
		await advance(500);
		act(() => result.current.handlers.onMouseEnter("B", makeAnchor()));
		await advance(500);
		await act(async () => resolveA("screen-A"));
		expect(result.current.state.activeTaskId).toBe("B");
		expect(result.current.state.html).toBe("screen-B");
		get.mockClear();
		await advance(3000);
		expect(get).toHaveBeenCalledTimes(3);
		expect(get.mock.calls.every(([arg]) => arg.taskId === "B")).toBe(true);
		expect(result.current.state.html).toBe("screen-B");
	});
});

describe("useTerminalPreview — portaled children", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
		document.body.innerHTML = "";
	});

	it("ignores a mouseenter whose target sits outside the anchor (context menu portal)", async () => {
		const { result } = renderHook(() => useTerminalPreview());
		const anchor = makeAnchor();
		const menuItem = makeAnchor();
		act(() => result.current.handlers.onMouseEnter("task-1", anchor, menuItem));
		await act(async () => {
			await vi.advanceTimersByTimeAsync(500);
		});
		expect(result.current.state.open).toBe(false);
		expect(mockedApi.request.getTerminalPreview).not.toHaveBeenCalled();
	});
});

describe("useTerminalPreview — ref chips inside the anchor", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
		document.body.innerHTML = "";
	});

	function makeCard() {
		const anchor = makeAnchor();
		const text = document.createElement("span");
		const chip = document.createElement("button");
		chip.setAttribute("data-task-ref", "seq:5");
		const chipLabel = document.createElement("span");
		chip.appendChild(chipLabel);
		anchor.append(text, chip);
		return { anchor, text, chip, chipLabel };
	}

	const hover = (el: Element) => act(() => {
		el.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
	});

	it("closes an open preview when the pointer moves onto a ref chip", async () => {
		const { result } = renderHook(() => useTerminalPreview());
		const { anchor, text, chipLabel } = makeCard();
		act(() => result.current.handlers.onMouseEnter("task-1", anchor, text));
		await act(async () => {
			await vi.advanceTimersByTimeAsync(500);
		});
		expect(result.current.state.open).toBe(true);

		hover(chipLabel);
		expect(result.current.state.open).toBe(false);
		expect(result.current.state.activeTaskId).toBeNull();
	});
});

describe("useTerminalPreview — document mouseover listener", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		document.body.innerHTML = "";
	});

	const overListeners = (spy: { mock: { calls: unknown[][] } }) => spy.mock.calls.filter(([type]) => type === "mouseover").length;

	it("attaches one listener while an anchor is hovered and removes it once the preview closes", async () => {
		const add = vi.spyOn(document, "addEventListener");
		const remove = vi.spyOn(document, "removeEventListener");
		const { result } = renderHook(() => useTerminalPreview());
		const anchor = makeAnchor();
		act(() => result.current.handlers.onMouseEnter("task-1", anchor, anchor));
		await act(async () => {
			await vi.advanceTimersByTimeAsync(500);
		});
		act(() => result.current.handlers.onMouseEnter("task-1", anchor, anchor));
		expect(overListeners(add)).toBe(1);
		expect(overListeners(remove)).toBe(0);

		act(() => result.current.handlers.onMouseLeave());
		await act(async () => {
			await vi.advanceTimersByTimeAsync(300);
		});
		expect(overListeners(remove)).toBe(1);
	});
});
