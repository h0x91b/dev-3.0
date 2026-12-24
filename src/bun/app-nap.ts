/**
 * Keep macOS App Nap off this process. A hidden or fully covered window otherwise drops the whole
 * host, dev3 Agent worker threads included, to background priority: a 66 ms CPU loop took 21 s.
 * `caffeinate` does not help, it only stops the machine sleeping. See
 * decisions/2026/12/24/app-nap-off-while-the-app-runs.md.
 */
import { createLogger } from "./logger";

const log = createLogger("app-nap");

/** Blocks the full nap (priority 4), while the Mac may still go to sleep. */
const USER_INITIATED_ALLOWING_IDLE_SYSTEM_SLEEP = 0x00efffffn;
/** Without it a hidden window still caps every thread at priority 28, below what agents run at. */
const LATENCY_CRITICAL = 0xff00000000n;
export const ACTIVITY_OPTIONS = USER_INITIATED_ALLOWING_IDLE_SYSTEM_SLEEP | LATENCY_CRITICAL;
const REASON = "Agents and schedulers run while the window is hidden";

/** Begins the activity and returns its token; 0 or null when macOS gave none. */
export type BeginActivity = (options: bigint, reason: string) => Promise<number | null>;

const beginActivity: BeginActivity = async (options, reason) => {
	const { dlopen, FFIType: T } = await import("bun:ffi");
	const cstr = (text: string) => Buffer.from(`${text}\0`);
	// One dlopen per signature: objc_msgSend must be called with the method's own argument types.
	const objc = dlopen("libobjc.A.dylib", {
		objc_getClass: { args: [T.ptr], returns: T.ptr },
		sel_registerName: { args: [T.ptr], returns: T.ptr },
		objc_retain: { args: [T.ptr], returns: T.ptr },
		objc_msgSend: { args: [T.ptr, T.ptr], returns: T.ptr },
	}).symbols;
	const withString = dlopen("libobjc.A.dylib", { objc_msgSend: { args: [T.ptr, T.ptr, T.ptr], returns: T.ptr } }).symbols;
	const withActivity = dlopen("libobjc.A.dylib", { objc_msgSend: { args: [T.ptr, T.ptr, T.u64, T.ptr], returns: T.ptr } }).symbols;
	const selector = (name: string) => objc.sel_registerName(cstr(name));

	const info = objc.objc_msgSend(objc.objc_getClass(cstr("NSProcessInfo")), selector("processInfo"));
	const text = withString.objc_msgSend(objc.objc_getClass(cstr("NSString")), selector("stringWithUTF8String:"), cstr(reason));
	const token = withActivity.objc_msgSend(info, selector("beginActivityWithOptions:reason:"), options, text);
	// The token arrives autoreleased, and the activity ends when it is freed.
	return token ? objc.objc_retain(token) : null;
};

let held = false;

/** Never ended on purpose: the activity lasts exactly as long as the process. */
export async function disableAppNap(platform: NodeJS.Platform = process.platform, begin: BeginActivity = beginActivity): Promise<void> {
	if (platform !== "darwin" || held) return;
	held = true;
	try {
		if (!(await begin(ACTIVITY_OPTIONS, REASON))) throw new Error("macOS returned no activity token");
		log.info("App Nap is off for this process");
	} catch (err) {
		held = false;
		log.warn("Could not turn App Nap off; a hidden window may slow agents down", { error: String(err) });
	}
}
