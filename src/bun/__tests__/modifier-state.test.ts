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

describe("optionDownFromFlags", () => {
	it("reads the alternate mask among other modifiers", async () => {
		vi.doMock("bun:ffi", () => ({ dlopen: vi.fn(), FFIType: {} }));
		const { optionDownFromFlags } = await import("../modifier-state");
		expect(optionDownFromFlags(0x80000n)).toBe(true);
		expect(optionDownFromFlags(0x80000n | 0x100000n)).toBe(true);
		expect(optionDownFromFlags(0n)).toBe(false);
		expect(optionDownFromFlags(0x20000n | 0x40000n | 0x100000n)).toBe(false);
	});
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

	it("reads the HID system state and returns the Option bit", async () => {
		const { isOptionKeyDown } = await import("../modifier-state");
		read.mockReturnValueOnce(0x80000n).mockReturnValueOnce(0x100000n);
		expect(isOptionKeyDown()).toBe(true);
		expect(isOptionKeyDown()).toBe(false);
		expect(read).toHaveBeenCalledWith(1);
	});

	it("is false when the read throws", async () => {
		const { isOptionKeyDown } = await import("../modifier-state");
		read.mockImplementation(() => { throw new Error("boom"); });
		expect(isOptionKeyDown()).toBe(false);
		expect(isOptionKeyDown()).toBe(false);
	});

	it("never loads the framework off macOS", async () => {
		setPlatform("linux");
		const { isOptionKeyDown } = await import("../modifier-state");
		expect(isOptionKeyDown()).toBe(false);
		expect(dlopen).not.toHaveBeenCalled();
	});

	it("tries to load the framework once when loading fails", async () => {
		dlopen.mockImplementation(() => { throw new Error("no CoreGraphics"); });
		const { isOptionKeyDown } = await import("../modifier-state");
		expect(isOptionKeyDown()).toBe(false);
		expect(isOptionKeyDown()).toBe(false);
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
