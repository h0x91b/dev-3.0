import { describe, it, expect, vi } from "vitest";

// Vitest runs under Node — bun:ffi does not resolve. Every test injects `load`.
vi.mock("bun:ffi", () => ({
	dlopen: vi.fn(() => {
		throw new Error("dlopen must not be reached in these tests");
	}),
	FFIType: {},
}));

import { createFrameSyncDisabler, type GtkFrameSyncCalls, type GtkFrameSyncDeps } from "../gtk-frame-sync";

const WIDGET = 0x1000;
const GDK_WINDOW = 0x2000;

function fakeCalls(overrides: Partial<GtkFrameSyncCalls> = {}): GtkFrameSyncCalls {
	return {
		gdkWindowOf: vi.fn(() => GDK_WINDOW),
		isX11Window: vi.fn(() => true),
		disableFrameSync: vi.fn(),
		...overrides,
	};
}

function deps(calls: GtkFrameSyncCalls, overrides: Partial<GtkFrameSyncDeps> = {}): GtkFrameSyncDeps {
	return { platform: "linux", env: {}, load: vi.fn(async () => calls), ...overrides };
}

describe("createFrameSyncDisabler", () => {
	it("turns a GTK that cannot be loaded into a permanent no-op", async () => {
		const d = deps(fakeCalls(), { load: vi.fn(async () => { throw new Error("libgtk-3.so.0: cannot open"); }) });
		const disable = createFrameSyncDisabler(d);
		await expect(disable(WIDGET)).resolves.toBe("unavailable");
		await expect(disable(WIDGET)).resolves.toBe("unavailable");
		expect(d.load).toHaveBeenCalledTimes(1);
	});
});
