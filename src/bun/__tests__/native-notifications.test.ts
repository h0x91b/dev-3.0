import { describe, it, expect, vi, afterEach } from "vitest";

vi.mock("electrobun/bun", () => ({
	PATHS: {
		VIEWS_FOLDER: "/fake-bundle/Resources/app/views/",
	},
	Utils: {
		showNotification: vi.fn(),
	},
	Updater: {},
}));

// Vitest runs under Node — bun:ffi does not resolve. The guard tests below
// never reach dlopen (headless/platform/existsSync checks come first).
vi.mock("bun:ffi", () => ({
	dlopen: vi.fn(() => {
		throw new Error("dlopen must not be reached in these tests");
	}),
	FFIType: { ptr: "ptr", function: "function", i32: "i32", void: "void" },
	JSCallback: class {
		ptr = 1;
		close() {}
	},
	CString: class {},
}));

const {
	encodeTaskNotificationIdentifier,
	decodeTaskNotificationIdentifier,
	_resetNativeNotificationsForTests,
} = await import("../native-notifications");

afterEach(() => {
	_resetNativeNotificationsForTests();
	delete process.env.DEV3_HEADLESS;
});

describe("task notification identifier codec", () => {
	it("round-trips a task target, stable per task so newer notifications replace older ones", () => {
		const target = {
			taskId: "ed35273b-70cf-4f93-8351-33fd77d2df47",
			projectId: "a1c9fe4e-8389-4214-9018-4a2580c261f0",
		};
		expect(decodeTaskNotificationIdentifier(encodeTaskNotificationIdentifier(target))).toEqual(target);
		expect(encodeTaskNotificationIdentifier(target)).toBe(encodeTaskNotificationIdentifier({ ...target }));
	});
});

