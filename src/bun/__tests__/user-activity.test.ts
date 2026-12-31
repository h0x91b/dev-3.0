import { expect, it, vi } from "vitest";
import { getUserIdleSeconds } from "../user-activity";

const elapsed = vi.hoisted(() => vi.fn());
vi.mock("bun:ffi", () => ({
	FFIType: {},
	dlopen: () => ({ symbols: { CGEventSourceSecondsSinceLastEventType: elapsed } }),
}));

it("does not report the previous idle period after the user starts typing", async () => {
	const { platform } = process;
	try {
		Object.defineProperty(process, "platform", { value: "darwin" });
		elapsed.mockReturnValueOnce(120).mockReturnValueOnce(0.02).mockReturnValueOnce(NaN);
		expect(await getUserIdleSeconds()).toBe(120);
		expect(await getUserIdleSeconds()).toBe(0);
		expect(await getUserIdleSeconds()).toBeNull();
	} finally {
		Object.defineProperty(process, "platform", { value: platform });
	}
});
