import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electrobun/bun", () => ({ PATHS: {}, Utils: {}, Updater: {} }));

const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");

function setPlatform(value: string) {
	Object.defineProperty(process, "platform", { value, configurable: true });
}

afterEach(() => {
	if (originalPlatform) Object.defineProperty(process, "platform", originalPlatform);
	vi.doUnmock("bun:ffi");
	vi.resetModules();
});

describe("isOptionKeyDown", () => {
	let dlopen: ReturnType<typeof vi.fn>;
	let read: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		vi.resetModules();
		read = vi.fn();
		dlopen = vi.fn(() => ({ symbols: { CGEventSourceFlagsState: read } }));
		vi.doMock("bun:ffi", () => ({ dlopen, FFIType: { i32: "i32", u64: "u64" } }));
		setPlatform("darwin");
	});

	it("reads the HID system state and returns the Option bit among other modifiers", async () => {
		const { isOptionKeyDown } = await import("../modifier-state");
		read.mockReturnValueOnce(0x80000n).mockReturnValueOnce(0x80000n | 0x100000n).mockReturnValueOnce(0x20000n | 0x40000n | 0x100000n).mockReturnValueOnce(0n);
		expect(isOptionKeyDown()).toBe(true);
		expect(isOptionKeyDown()).toBe(true);
		expect(isOptionKeyDown()).toBe(false);
		expect(isOptionKeyDown()).toBe(false);
		expect(read).toHaveBeenCalledWith(1);
	});

	it("throws when the read throws, so the caller does not take it for Option being up", async () => {
		const { isOptionKeyDown } = await import("../modifier-state");
		read.mockImplementation(() => { throw new Error("boom"); });
		expect(() => isOptionKeyDown()).toThrow("boom");
		expect(() => isOptionKeyDown()).toThrow("boom");
	});

	it("never loads the framework off macOS", async () => {
		setPlatform("linux");
		const { isOptionKeyDown } = await import("../modifier-state");
		expect(isOptionKeyDown()).toBe(false);
		expect(dlopen).not.toHaveBeenCalled();
	});

	it("throws when the framework cannot load, trying to load it only once", async () => {
		dlopen.mockImplementation(() => { throw new Error("no CoreGraphics"); });
		const { isOptionKeyDown } = await import("../modifier-state");
		expect(() => isOptionKeyDown()).toThrow("no CoreGraphics");
		expect(() => isOptionKeyDown()).toThrow("no CoreGraphics");
		expect(dlopen).toHaveBeenCalledTimes(1);
	});

	it("answers false to a remote call without touching the framework", async () => {
		const { isOptionKeyDown } = await import("../modifier-state");
		const { runAsRemoteRpc } = await import("../rpc-origin");
		read.mockReturnValue(0x80000n);
		await expect(runAsRemoteRpc(async () => isOptionKeyDown())).resolves.toBe(false);
		expect(dlopen).not.toHaveBeenCalled();
		expect(isOptionKeyDown()).toBe(true);
	});
});
