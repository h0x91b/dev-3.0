import { describe, it, expect, vi } from "vitest";

vi.mock("electrobun/bun", () => ({
	PATHS: { VIEWS_FOLDER: "/fake-bundle/Resources/app/views/" },
	Utils: {},
	Updater: {},
}));

// Vitest runs under Node — bun:ffi does not resolve. Every test injects `load`.
vi.mock("bun:ffi", () => ({
	dlopen: vi.fn(() => {
		throw new Error("dlopen must not be reached in these tests");
	}),
	FFIType: { void: "void" },
}));

const { createWindowsMenuAdopter } = await import("../native-window-menu");

function deps(overrides: Partial<Parameters<typeof createWindowsMenuAdopter>[0]> = {}) {
	const native = vi.fn();
	const load = vi.fn(() => native);
	return {
		native,
		load,
		adopter: createWindowsMenuAdopter({
			platform: "darwin",
			headless: false,
			dylibPath: () => "/bundle/native/dev3-window-menu.dylib",
			exists: () => true,
			load,
			...overrides,
		}),
	};
}

describe("createWindowsMenuAdopter", () => {
	it("survives a dylib that fails to load (not retried) or a native call that throws", () => {
		const load = vi.fn(() => {
			throw new Error("bad image");
		});
		const { adopter } = deps({ load });
		expect(() => adopter()).not.toThrow();
		adopter();
		expect(load).toHaveBeenCalledTimes(1);

		// It also survives the native call itself throwing.
		const { adopter: throwing } = deps({
			load: () => () => {
				throw new Error("boom");
			},
		});
		expect(() => throwing()).not.toThrow();
	});
});
