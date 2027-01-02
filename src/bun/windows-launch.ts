import type { Pointer } from "bun:ffi";
import { dirname, join } from "node:path";
import { createLogger } from "./logger";

const log = createLogger("windows-launch");
const FILE_NOT_FOUND = 0x80070002; // HRESULT_FROM_WIN32(ERROR_FILE_NOT_FOUND)

/** Use the same loader, channel preferences and fixed-runtime overrides as Electrobun. */
export async function webView2Missing(): Promise<boolean> {
	try {
		const { dlopen, FFIType: { ptr, i32, u64, void: nothing } } = await import("bun:ffi");
		const ole = dlopen("ole32.dll", { CoTaskMemFree: { args: [u64], returns: nothing } });
		const loader = dlopen(join(dirname(process.execPath), "WebView2Loader.dll"), {
			GetAvailableCoreWebView2BrowserVersionString: { args: [ptr, ptr], returns: i32 },
		});
		const version = new BigUint64Array(1);
		const hr = loader.symbols.GetAvailableCoreWebView2BrowserVersionString(null, version) >>> 0;
		if (version[0]) ole.symbols.CoTaskMemFree(version[0]);
		if (hr === FILE_NOT_FOUND) return true;
		if (hr !== 0) log.warn("WebView2 check inconclusive", { hr });
	} catch (error) {
		log.warn("Cannot check WebView2; waiting for the renderer", { error: String(error) });
	}
	return false;
}

export function windowsLaunchMessage(missing: boolean, file: string): string {
	const cause = missing
		? "Windows couldn't find Microsoft Edge WebView2. dev3 needs it to display the window."
		: "The dev3 window didn't load in time. Microsoft Edge WebView2 may not be working.";
	return `${cause}\n\nRun dev3 Setup again to install WebView2. If it's already installed, repair it in Windows Settings under Apps, then open dev3 again.\n\nLog: ${file}`;
}

/** Windows owns the message after we exit. Never wait for an answer from a dead or disconnected desktop. */
export async function showWindowsLaunchFailure(message: string): Promise<void> {
	if (process.env.CI || process.env.GITHUB_ACTIONS || process.env.TF_BUILD || process.env.DEV3_HEADLESS === "1" || process.env.SSH_CONNECTION) return;
	try {
		const { dlopen, read, FFIType: { ptr, u32, i32, u64, void: nothing } } = await import("bun:ffi");
		const user = dlopen("user32.dll", {
			OpenInputDesktop: { args: [u32, i32, u32], returns: ptr },
			CloseDesktop: { args: [ptr], returns: i32 },
		}).symbols;
		const desktop = user.OpenInputDesktop(0, 0, 1); // DESKTOP_READOBJECTS
		if (!desktop) return;
		user.CloseDesktop(desktop);

		// OpenInputDesktop can also succeed in a disconnected RDP session. Require WTSActive as well.
		const wts = dlopen(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "wtsapi32.dll"), {
			WTSQuerySessionInformationW: { args: [ptr, u32, u32, ptr, ptr], returns: i32 },
			WTSFreeMemory: { args: [u64], returns: nothing },
			WTSSendMessageW: { args: [ptr, u32, ptr, u32, ptr, u32, u32, u32, ptr, i32], returns: i32 },
		}).symbols;
		const session = 0xffffffff; // WTS_CURRENT_SESSION
		const state = new BigUint64Array(1);
		const size = new Uint32Array(1);
		if (!wts.WTSQuerySessionInformationW(null, session, 8 /* WTSConnectState */, state, size)) return;
		try {
			if (size[0] < 4 || !state[0] || read.u32(Number(state[0]) as Pointer) !== 0) return;
		} finally {
			wts.WTSFreeMemory(state[0]);
		}
		const title = Buffer.from("dev3 couldn't start", "utf16le");
		const body = Buffer.from(message, "utf16le");
		if (!wts.WTSSendMessageW(null, session, title, title.length, body, body.length, 0x10 /* MB_ICONERROR */, 0, new Uint32Array(1), 0)) {
			log.warn("Windows could not display the launch error");
		}
	} catch (error) {
		log.warn("Cannot show the launch error", { error: String(error) });
	}
}
