// Asks the OS whether Option is physically down: the page can miss a dictation hold.
// See decisions/2026/12/22/host-option-probe-holds-agent-dialogs.md.

import { dlopen, FFIType } from "bun:ffi";
import { createLogger } from "./logger";
import { isRemoteRpcCall } from "./rpc-origin";

const log = createLogger("modifier-state");

/** kCGEventSourceStateHIDSystemState: the hardware state, not one app's view of it. */
const HID_SYSTEM_STATE = 1;
/** kCGEventFlagMaskAlternate. */
const OPTION_FLAG_MASK = 0x80000n;

export function optionDownFromFlags(flags: bigint): boolean {
	return (flags & OPTION_FLAG_MASK) !== 0n;
}

type FlagsState = (stateId: number) => bigint;

let flagsState: FlagsState | null = null;
let loadFailed = false;
let readFailureLogged = false;

function loadFlagsState(): FlagsState | null {
	if (flagsState) return flagsState;
	if (loadFailed) return null;
	try {
		const library = dlopen("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics", {
			CGEventSourceFlagsState: { args: [FFIType.i32], returns: FFIType.u64 },
		});
		flagsState = library.symbols.CGEventSourceFlagsState as FlagsState;
		return flagsState;
	} catch (err) {
		loadFailed = true;
		log.warn("CGEventSourceFlagsState unavailable — host Option probe disabled", { error: String(err) });
		return null;
	}
}

/** False off macOS, for a remote tab (the host keyboard is not its user's) and when the probe cannot load or read. */
export function isOptionKeyDown(): boolean {
	if (process.platform !== "darwin" || isRemoteRpcCall()) return false;
	const read = loadFlagsState();
	if (!read) return false;
	try {
		return optionDownFromFlags(read(HID_SYSTEM_STATE));
	} catch (err) {
		if (!readFailureLogged) {
			readFailureLogged = true;
			log.warn("CGEventSourceFlagsState call failed", { error: String(err) });
		}
		return false;
	}
}
