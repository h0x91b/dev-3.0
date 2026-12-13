#!/usr/bin/env bun
/**
 * Real-kernel proof for the macOS signal quit watch, in the shape of a packaged app:
 * the main thread ignores SIGTERM/SIGINT (as Electrobun's native layer does) and the
 * watch lives in a Worker, which never receives process signals itself.
 *
 * Run: bun run test:signal-quit-watch-e2e
 */

import { dlopen, FFIType } from "bun:ffi";

if (process.platform !== "darwin") {
	console.log("skip - macOS only");
	process.exit(0);
}

const libc = dlopen("libSystem.B.dylib", {
	signal: { args: [FFIType.i32, FFIType.u64], returns: FFIType.u64 },
	kill: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
});
const SIG_IGN = 1;
libc.symbols.signal(2, SIG_IGN);
libc.symbols.signal(15, SIG_IGN);

const workerSource = `
import { installSignalQuitWatch } from ${JSON.stringify(new URL("../signal-quit-watch.ts", import.meta.url).pathname)};
const watch = await installSignalQuitWatch();
self.onmessage = () => postMessage(watch ? watch.consume() : "no-watch");
postMessage("ready");
`;
const worker = new Worker(URL.createObjectURL(new Blob([workerSource], { type: "application/typescript" })));
const replies: unknown[] = [];
let wake: (() => void) | null = null;
worker.onmessage = (e) => {
	replies.push(e.data);
	wake?.();
};
const next = () => new Promise<unknown>((resolve) => {
	if (replies.length) return resolve(replies.shift());
	wake = () => { wake = null; resolve(replies.shift()); };
});

let failures = 0;
function check(condition: boolean, message: string): void {
	if (condition) console.log(`  ok   - ${message}`);
	else {
		failures++;
		console.error(`  FAIL - ${message}`);
	}
}

const ask = async () => { worker.postMessage("consume"); return next(); };
check((await next()) === "ready", "the watch installs inside a Worker");
check((await ask()) === null, "nothing is reported before a signal");
libc.symbols.kill(process.pid, 15);
check((await ask()) === "SIGTERM", "an ignored SIGTERM is still seen");
check((await ask()) === null, "the signal is reported once");
libc.symbols.kill(process.pid, 2);
check((await ask()) === "SIGINT", "an ignored SIGINT is seen too");
worker.terminate();
console.log(failures === 0 ? "\nall passed" : `\n${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
