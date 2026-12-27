// macOS logout, restart and shutdown (compiled shim, src/native/macos/dev3-session-end.m).
//
// Electrobun answers every quit request with "cancel", which stops a logout. The shim answers "later" for those and
// tells us. Without it (other systems, headless, missing dylib) such a quit is asked about like Cmd+Q, as before.
//
// See decisions/2026/12/27/quit-asks-while-agents-work.md.

import { join } from "node:path";
import { existsSync } from "node:fs";
import { dlopen, FFIType, JSCallback, type Pointer } from "bun:ffi";
import { PATHS } from "./electrobun-platform";
import { createLogger } from "./logger";

const log = createLogger("native-session-end");

// Module-level so the trampoline is never garbage-collected while the native side holds its pointer.
let callback: JSCallback | null = null;

export function initNativeSessionEnd(onEnd: () => void): boolean {
	if (callback) return true;
	if (process.platform !== "darwin" || process.env.DEV3_HEADLESS === "1") return false;
	try {
		const dylib = join(PATHS.VIEWS_FOLDER, "..", "native", "dev3-session-end.dylib");
		if (!existsSync(dylib)) {
			log.info("session-end shim dylib not found: a logout is treated like Cmd+Q", { dylib });
			return false;
		}
		const lib = dlopen(dylib, { dev3_session_end_init: { args: [FFIType.function], returns: FFIType.i32 } });
		// threadsafe: called on the AppKit main thread, not the Bun worker.
		callback = new JSCallback(onEnd, { args: [], returns: FFIType.void, threadsafe: true });
		if (lib.symbols.dev3_session_end_init(callback.ptr as Pointer) === 1) return true;
	} catch (err) {
		log.warn("session-end shim failed to load: a logout is treated like Cmd+Q", { error: String(err) });
	}
	callback?.close();
	callback = null;
	return false;
}
