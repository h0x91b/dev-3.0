import { copyTextToClipboard } from "../clipboard";

describe("copyTextToClipboard", () => {
	const execCommand = vi.fn(() => true);

	beforeEach(() => {
		Object.defineProperty(document, "execCommand", { configurable: true, value: execCommand });
		execCommand.mockClear();
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		document.body.innerHTML = "";
	});

	it("hands focus back to the control that asked, when the fallback has to borrow it", async () => {
		vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText: vi.fn(async () => { throw new Error("NotAllowedError"); }) } });
		const button = document.createElement("button");
		document.body.appendChild(button);
		button.focus();
		const focus = vi.spyOn(button, "focus");

		await expect(copyTextToClipboard("bun run lint")).resolves.toBe(true);

		expect(execCommand).toHaveBeenCalledWith("copy");
		expect(document.activeElement).toBe(button);
		expect(focus).toHaveBeenCalledWith({ preventScroll: true });
		expect(document.querySelector("textarea")).toBeNull();
	});

	it("cleans up and hands focus back even when the copy command throws", async () => {
		vi.stubGlobal("navigator", { ...navigator, clipboard: undefined });
		execCommand.mockImplementationOnce(() => { throw new Error("blocked"); });
		const button = document.createElement("button");
		document.body.appendChild(button);
		button.focus();

		await expect(copyTextToClipboard("x")).resolves.toBe(false);

		expect(document.activeElement).toBe(button);
		expect(document.querySelector("textarea")).toBeNull();
	});

	it("uses the Clipboard API when it is there, without touching focus", async () => {
		const writeText = vi.fn(async () => undefined);
		vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });

		await expect(copyTextToClipboard("x")).resolves.toBe(true);

		expect(writeText).toHaveBeenCalledWith("x");
		expect(execCommand).not.toHaveBeenCalled();
	});
});
