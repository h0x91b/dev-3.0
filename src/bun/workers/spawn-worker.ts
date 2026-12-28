import { parentPort } from "node:worker_threads";
import type { StartOrder, StartReport } from "../spawn-thread";

// Starts a program for the main thread, because the kernel can hold the start itself for seconds. The order comes
// ready from `spawn.ts` (checks, folder, environment), so the plain Bun call is right here. Bundled by scripts/build-cli.ts.
const tell = (report: StartReport, buffers: ArrayBuffer[] = []): void => parentPort!.postMessage(report, buffers);

const bytes = (stream: ReadableStream<Uint8Array>): Promise<ArrayBuffer> => new Response(stream).arrayBuffer().catch(() => new ArrayBuffer(0));

parentPort!.on("message", async ({ id, cmd, cwd, env, detached }: StartOrder) => {
	try {
		const asked = performance.now();
		const proc = Bun.spawn(cmd, { cwd, env, detached, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
		tell({ id, kind: "started", pid: proc.pid, tookMs: performance.now() - asked });
		const [stdout, stderr, code] = await Promise.all([bytes(proc.stdout), bytes(proc.stderr), proc.exited]);
		tell({ id, kind: "ended", code, stdout, stderr }, [stdout, stderr]);
	} catch (error) {
		tell({ id, kind: "refused", message: error instanceof Error ? error.message : String(error), code: (error as NodeJS.ErrnoException)?.code });
	}
});
tell({ id: 0, kind: "ready" });
