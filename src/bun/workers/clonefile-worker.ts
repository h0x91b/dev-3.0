import { dlopen, FFIType } from "bun:ffi";
import { statSync } from "node:fs";
import { parentPort, workerData } from "node:worker_threads";
import { cloneFolder } from "../clone-tree";
import type { ClonefileJob, ClonefileReply } from "../cow-clone";

const CLONE_NOFOLLOW = 1;

// clonefile(2) blocks its thread; here that is never the host's event loop.
// Bundled to dist/workers by scripts/build-cli.ts.
function run({ src, dst, drafts }: ClonefileJob): ClonefileReply {
	const lib = dlopen("libSystem.B.dylib", {
		clonefile: { args: [FFIType.cstring, FFIType.cstring, FFIType.u32], returns: FFIType.i32 },
	});
	const clone = (flags: number) => (from: string, to: string) => {
		const result = lib.symbols.clonefile(Buffer.from(`${from}\0`, "utf-8"), Buffer.from(`${to}\0`, "utf-8"), flags);
		if (result !== 0) throw new Error(`clonefile returned ${result}`);
	};
	try {
		// A link given as the source stands for what it points to; one inside the tree stays a link.
		if (statSync(src).isDirectory()) cloneFolder(src, dst, drafts, clone(CLONE_NOFOLLOW));
		else clone(0)(src, dst);
		return { ok: true };
	} finally {
		lib.close();
	}
}

try {
	parentPort?.postMessage(run(workerData as ClonefileJob));
} catch (error) {
	parentPort?.postMessage({ ok: false, error: String(error) } satisfies ClonefileReply);
}
