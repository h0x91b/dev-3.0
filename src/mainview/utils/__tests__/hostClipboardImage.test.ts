import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../rpc", () => ({ api: { request: { pasteClipboardImage: vi.fn() } } }));

import { api } from "../../rpc";
import { readHostClipboardImage, shouldReadHostClipboardImage } from "../hostClipboardImage";

const mockedRead = vi.mocked(api.request.pasteClipboardImage);
const realNavigator = globalThis.navigator;

function setPlatform(platform: string, userAgent: string) {
	Object.defineProperty(globalThis, "navigator", { value: { platform, userAgent }, writable: true, configurable: true });
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function paste(opts: { trusted?: boolean; text?: string; items?: unknown[]; files?: File[]; noClip?: boolean } = {}): any {
	return {
		isTrusted: opts.trusted ?? true,
		clipboardData: opts.noClip ? null : {
			getData: (type: string) => (type === "text/plain" ? opts.text ?? "" : ""),
			items: opts.items ?? [],
			files: opts.files ?? [],
		},
	};
}

describe("shouldReadHostClipboardImage", () => {
	beforeEach(() => {
		setPlatform("Linux x86_64", "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15");
		(window as unknown as Record<string, unknown>).__electrobunWebviewId = 1;
	});
	afterEach(() => {
		Object.defineProperty(globalThis, "navigator", { value: realNavigator, writable: true, configurable: true });
		delete (window as unknown as Record<string, unknown>).__electrobunWebviewId;
	});

	it("asks the host for a trusted empty paste in the Linux desktop shell (what WebKitGTK delivers)", () => {
		expect(
			shouldReadHostClipboardImage(paste()),
			"cause: WebKitGTK's empty clipboard-image paste was ignored. fix: read the host clipboard for a trusted, empty Linux desktop paste",
		).toBe(true);
		expect(shouldReadHostClipboardImage(paste({ noClip: true }))).toBe(true);
	});

	it("never in a browser tab, whose host clipboard belongs to another machine", () => {
		delete (window as unknown as Record<string, unknown>).__electrobunWebviewId;
		expect(shouldReadHostClipboardImage(paste()), "cause: remote mode read the dev3 host's clipboard. fix: gate on !isRemote()").toBe(false);
	});
});

describe("readHostClipboardImage", () => {
	beforeEach(() => mockedRead.mockReset());
	afterEach(() => vi.useRealTimers());

	it("times out instead of hanging, and a late reply is discarded", async () => {
		vi.useFakeTimers();
		let reply!: (v: { path: string }) => void;
		mockedRead.mockReturnValue(new Promise((r) => { reply = r; }));
		const pending = readHostClipboardImage("p1", 1000);
		await vi.advanceTimersByTimeAsync(1000);
		expect(await pending, "cause: a stuck clipboard owner left the paste hanging. fix: settle as timeout").toEqual({ kind: "timeout" });
		reply({ path: "/u/late.png" });
		expect(await pending).toEqual({ kind: "timeout" });
	});
});
