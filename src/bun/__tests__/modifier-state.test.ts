import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("electrobun/bun", () => ({ PATHS: {}, Utils: {}, Updater: {} }));
vi.mock("bun:ffi", () => ({
	dlopen: vi.fn(() => { throw new Error("no CoreGraphics"); }),
	FFIType: { i32: "i32", u64: "u64" },
}));

import { isOptionKeyDown, optionDownFromFlags } from "../modifier-state";

const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");

afterEach(() => {
	if (originalPlatform) Object.defineProperty(process, "platform", originalPlatform);
});

describe("optionDownFromFlags", () => {
	it("reads the alternate mask, as a number or a bigint", () => {
		expect(optionDownFromFlags(0x80000)).toBe(true);
		expect(optionDownFromFlags(0x80000n | 0x100000n)).toBe(true);
	});

	it("ignores every other modifier", () => {
		expect(optionDownFromFlags(0)).toBe(false);
		expect(optionDownFromFlags(0x20000 | 0x40000 | 0x100000)).toBe(false);
	});
});

describe("isOptionKeyDown", () => {
	it("is false off macOS without touching the framework", () => {
		Object.defineProperty(process, "platform", { value: "linux" });
		expect(isOptionKeyDown()).toBe(false);
	});

	it("is false on macOS when the framework cannot be loaded", () => {
		Object.defineProperty(process, "platform", { value: "darwin" });
		expect(isOptionKeyDown()).toBe(false);
		expect(isOptionKeyDown()).toBe(false);
	});
});
