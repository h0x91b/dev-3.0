// kCGEventSourceStateHIDSystemState and kCGAnyInputEventType (CGEventTypes.h).
const HID_SYSTEM_STATE = 1;
const ANY_INPUT = 0xffffffff;

let elapsed: ((source: number, event: number) => number) | null | undefined;

/** Seconds since keyboard, mouse or tablet input. Cache the binding, never the reading. */
export async function getUserIdleSeconds(): Promise<number | null> {
	if (process.platform !== "darwin") return null;
	try {
		if (elapsed === undefined) {
			const { dlopen, FFIType } = await import("bun:ffi");
			elapsed = dlopen("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics", {
				CGEventSourceSecondsSinceLastEventType: { args: [FFIType.i32, FFIType.u32], returns: FFIType.f64 },
			}).symbols.CGEventSourceSecondsSinceLastEventType;
		}
		const seconds = elapsed?.(HID_SYSTEM_STATE, ANY_INPUT);
		return seconds !== undefined && Number.isFinite(seconds) && seconds >= 0 ? Math.round(seconds) : null;
	} catch {
		if (elapsed === undefined) elapsed = null;
		return null;
	}
}
