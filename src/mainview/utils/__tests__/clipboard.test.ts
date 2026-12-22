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

	it("hands the browser text still being read within the click, and copies it later where that is refused", async () => {
		const write = vi.fn(async (_items: unknown[]) => {});
		const writeText = vi.fn(async (_text: string) => {});
		vi.stubGlobal("ClipboardItem", class { constructor(readonly data: Record<string, Promise<Blob>>) {} });
		vi.stubGlobal("navigator", { ...navigator, clipboard: { write, writeText } });
		let arrive!: (text: string) => void;
		const copied = copyTextToClipboard(new Promise<string>((resolve) => { arrive = resolve; }));
		expect(write).toHaveBeenCalledTimes(1);
		arrive("whole reply");
		await expect(copied).resolves.toBe(true);

		write.mockRejectedValueOnce(new Error("NotAllowedError"));
		await expect(copyTextToClipboard(Promise.resolve("again"))).resolves.toBe(true);
		expect(writeText).toHaveBeenCalledWith("again");
		write.mockRejectedValueOnce(new Error("NotAllowedError"));
		await expect(copyTextToClipboard(Promise.reject(new Error("offline")))).resolves.toBe(false);
	});
});
