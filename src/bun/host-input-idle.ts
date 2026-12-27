// How long this computer's own keyboard and pointer have been still, read in-process so a
// synchronous decision can ask. See decisions/2026/12/27/launches-start-without-the-user.md.

import { dlopen, FFIType, ptr } from "bun:ffi";
import { createLogger } from "./logger";

const log = createLogger("host-input-idle");

/** kCGEventSourceStateHIDSystemState and kCGAnyInputEventType. */
const HID_SYSTEM_STATE = 1;
const ANY_INPUT_EVENT = 0xffffffff;

let read: (() => number) | null | undefined;

function loadReader(): (() => number) | null {
	if (process.platform === "darwin") {
		const { symbols } = dlopen("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics", {
			CGEventSourceSecondsSinceLastEventType: { args: [FFIType.i32, FFIType.u32], returns: FFIType.f64 },
		});
		return () => symbols.CGEventSourceSecondsSinceLastEventType(HID_SYSTEM_STATE, ANY_INPUT_EVENT) * 1000;
	}
	if (process.platform === "win32") {
		const user32 = dlopen("user32.dll", { GetLastInputInfo: { args: [FFIType.ptr], returns: FFIType.i32 } }).symbols;
		const kernel32 = dlopen("kernel32.dll", { GetTickCount: { args: [], returns: FFIType.u32 } }).symbols;
		return () => {
			// LASTINPUTINFO { UINT cbSize; DWORD dwTime }: both ticks are 32-bit and wrap together.
			const info = new Uint32Array([8, 0]);
			if (!user32.GetLastInputInfo(ptr(info))) return Number.NaN;
			return (kernel32.GetTickCount() - info[1]!) >>> 0;
		};
	}
	return null;
}

/** Null when this system cannot say (Linux, a failed read): the caller then goes by what its pages report. */
export function hostInputIdleMs(): number | null {
	try {
		if (read === undefined) read = loadReader();
		const ms = read?.() ?? null;
		return ms !== null && Number.isFinite(ms) && ms >= 0 ? ms : null;
	} catch (err) {
		read = null;
		log.warn("host input idle time unavailable", { error: String(err) });
		return null;
	}
}
