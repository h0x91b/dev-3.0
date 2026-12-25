import { openFileInNewTab, opensSafelyOnWindows, resetWindowsHostOpenCache, windowsHostOpenAvailable } from "../file-open-browser";

const request = vi.hoisted(() => ({
	createFileLink: vi.fn(async (params: { path: string; download?: boolean }) => ({ url: params.download ? "/file/dl/spec.md?download=1" : "/file/tok/spec.md" })),
	getWindowsHostOpen: vi.fn(async () => ({ available: true })),
}));
vi.mock("../rpc", () => ({ api: { request } }));

beforeEach(() => {
	vi.clearAllMocks();
	resetWindowsHostOpenCache();
});

describe("windowsHostOpenAvailable", () => {
	it("never asks the server from a remote hostname, where it would open a window at home", async () => {
		expect(await windowsHostOpenAvailable("dev3.pavlenko.co.uk")).toBe(false);
		expect(request.getWindowsHostOpen).not.toHaveBeenCalled();
	});
});

describe("openFileInNewTab", () => {
	it("opens the tab inside the click, cuts its opener, then points it at the link", async () => {
		const tab = { opener: window as unknown, location: { replace: vi.fn() }, close: vi.fn() };
		const open = vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
		const pending = openFileInNewTab("/wt/spec.md");
		expect(open).toHaveBeenCalledWith("", "_blank");
		await pending;
		expect(tab.opener).toBeNull();
		expect(tab.location.replace).toHaveBeenCalledWith(new URL("/file/tok/spec.md", window.location.href).href);
		open.mockRestore();
	});
});

describe("opensSafelyOnWindows", () => {
	it("allows documents and media, never scripts or programs", () => {
		for (const path of ["/a/report.html", "/a/spec.MD", "/a/clip.mp4", "C:\\a\\shot.png"]) expect(opensSafelyOnWindows(path)).toBe(true);
		for (const path of ["/a/build.js", "/a/run.bat", "/a/setup.exe", "/a/link.lnk", "/a/x.ps1", "/a/Makefile", "/a/.bashrc", "/a/data.csv", "/a/doc.pdf"]) expect(opensSafelyOnWindows(path)).toBe(false);
	});
});
