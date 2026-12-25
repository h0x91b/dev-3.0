import { describe, expect, it, vi } from "vitest";
import { handleNotificationClick, type NotificationClickDeps } from "../notification-click";

function deps(overrides: Partial<NotificationClickDeps> = {}) {
	return {
		getWindowCount: vi.fn(() => 1),
		openMainWindow: vi.fn(),
		isAppForeground: vi.fn(() => false),
		focusFocusedWindow: vi.fn(),
		...overrides,
	};
}

describe("handleNotificationClick", () => {
	it("opens a window when the app sits window-less in the dock", () => {
		const d = deps({ getWindowCount: vi.fn(() => 0) });
		expect(handleNotificationClick(d)).toBe("opened-window");
		expect(d.openMainWindow).toHaveBeenCalledTimes(1);
		expect(d.focusFocusedWindow).not.toHaveBeenCalled();
	});
});
