// Physical Option key state, asked of the OS instead of the page.
//
// The page can lose a held-Option hold (or never see it) while the user dictates, so
// agent dialogs ask the host. `CGEventSourceFlagsState` reads the HID-level flags and
// needs no permission prompt. See decisions/2026/12/22/host-option-probe-holds-agent-dialogs.md.

import { dlopen, FFIType } from "bun:ffi";
import { createLogger } from "./logger";

const log = createLogger("modifier-state");

/** kCGEventSourceStateHIDSystemState: the hardware state, not one app's view of it. */
const HID_SYSTEM_STATE = 1;
/** kCGEventFlagMaskAlternate. */
const OPTION_FLAG_MASK = 0x80000n;

export function optionDownFromFlags(flags: number | bigint): boolean {
	return (BigInt(flags) & OPTION_FLAG_MASK) !== 0n;
}

type FlagsState = (stateId: number) => number | bigint;

let flagsState: FlagsState | null = null;
let loadFailed = false;

function loadFlagsState(): FlagsState | null {
	if (flagsState) return flagsState;
	if (loadFailed) return null;
	try {
		const lib = dlopen("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics", {
			CGEventSourceFlagsState: { args: [FFIType.i32], returns: FFIType.u64 },
		});
		flagsState = lib.symbols.CGEventSourceFlagsState as FlagsState;
		return flagsState;
	} catch (err) {
		loadFailed = true;
		log.warn("CGEventSourceFlagsState unavailable — host Option probe disabled", { error: String(err) });
		return null;
	}
}

/** Whether the Option key is physically down right now; false off macOS or when the probe cannot load. */
export function isOptionKeyDown(): boolean {
	if (process.platform !== "darwin") return false;
	const read = loadFlagsState();
	if (!read) return false;
	try {
		return optionDownFromFlags(read(HID_SYSTEM_STATE));
	} catch {
		return false;
	}
}
