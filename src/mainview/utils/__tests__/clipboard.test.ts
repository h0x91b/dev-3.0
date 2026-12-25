import { copyTextInClick, copyTextToClipboard } from "../clipboard";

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

describe("copyTextInClick", () => {
	/** The user's click still counts until the first task boundary, as in WebKit. */
	let activated = true;
	const written: string[] = [];
	const webview = (options: { copyEvent?: boolean; writeText?: (text: string) => Promise<void> }) => {
		activated = true;
		written.length = 0;
		setTimeout(() => (activated = false), 0);
		Object.defineProperty(document, "execCommand", {
			configurable: true,
			value: vi.fn(() => {
				if (!options.copyEvent || !activated) return false;
				const event = new Event("copy", { bubbles: true, cancelable: true });
				Object.defineProperty(event, "clipboardData", { value: { setData: (_type: string, text: string) => written.push(text) } });
				document.body.dispatchEvent(event);
				return true;
			}),
		});
		vi.stubGlobal("navigator", { ...navigator, clipboard: options.writeText ? { writeText: options.writeText } : undefined });
	};
	const later = <T,>(ms: number, end: (resolve: (value: T) => void, reject: (error: Error) => void) => void) => new Promise<T>((resolve, reject) => setTimeout(() => end(resolve, reject), ms));

	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it("writes inside the click, so a clipboard that refuses later cannot cost the user the copy", async () => {
		webview({ copyEvent: true, writeText: () => later<void>(20, (_ok, no) => no(new Error("NotAllowedError"))) });
		await expect(copyTextInClick("push it")).resolves.toBe(true);
		expect(written).toEqual(["push it"]);
	});

	it("gives up on a write that never answers, instead of leaving a dead button", async () => {
		vi.useFakeTimers();
		webview({ writeText: () => new Promise(() => {}) });
		const copy = copyTextInClick("push it");
		await vi.advanceTimersByTimeAsync(2_000);
		await expect(copy).resolves.toBe(false);
	});
});
