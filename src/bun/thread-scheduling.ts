/**
 * How macOS schedules the thread that runs the app's JavaScript. By default it competes at the same
 * priority as every test and build the agents start, and on a busy Mac it lost: work of 100 ms took 1.5 s.
 * Threads and processes started from here keep the default priority. See
 * decisions/2026/12/24/app-js-thread-runs-user-interactive.md.
 */
import { createLogger } from "./logger";

const log = createLogger("thread-scheduling");

const QOS_CLASS_USER_INTERACTIVE = 0x21;
const PROC_PIDTHREADID64INFO = 15;
/** sizeof(struct proc_threadinfo) and sizeof(struct rusage_info_v0) in the macOS SDK. */
const THREAD_INFO_BYTES = 112;
const RUSAGE_V0_BYTES = 96;

export interface ThreadState {
	/** CPU time this thread has used since it started. */
	cpuMs: number;
	priority: number;
	/** The highest priority macOS allows it now: 4 in a full App Nap or in the background, 28 in a partial one, 63 otherwise. */
	maxPriority: number;
}

export interface ThreadScheduling {
	/** The number macOS tools show for this thread. */
	threadId: string;
	raise: () => boolean;
	thread: () => ThreadState | null;
	/** The memory macOS charges to the process. RSS also counts freed pages it has not taken back, gigabytes of them. */
	footprintMb: () => number | null;
}

/** Must be called on the thread it describes. Null off macOS and when the system library cannot be bound. */
export async function bindThreadScheduling(platform: NodeJS.Platform = process.platform): Promise<ThreadScheduling | null> {
	if (platform !== "darwin") return null;
	try {
		const { dlopen, FFIType: T, ptr } = await import("bun:ffi");
		const lib = dlopen("libSystem.B.dylib", {
			pthread_set_qos_class_self_np: { args: [T.u32, T.i32], returns: T.i32 },
			pthread_threadid_np: { args: [T.ptr, T.ptr], returns: T.i32 },
			proc_pidinfo: { args: [T.i32, T.i32, T.u64, T.ptr, T.i32], returns: T.i32 },
			proc_pid_rusage: { args: [T.i32, T.i32, T.ptr], returns: T.i32 },
		}).symbols;
		const id = new BigUint64Array(1);
		if (lib.pthread_threadid_np(null, ptr(id)) !== 0) throw new Error("no thread id");
		const threadId = id[0]!;
		const threadInfo = new DataView(new ArrayBuffer(THREAD_INFO_BYTES));
		const rusage = new DataView(new ArrayBuffer(RUSAGE_V0_BYTES));
		return {
			threadId: String(threadId),
			raise: () => lib.pthread_set_qos_class_self_np(QOS_CLASS_USER_INTERACTIVE, 0) === 0,
			thread: () => {
				const read = lib.proc_pidinfo(process.pid, PROC_PIDTHREADID64INFO, threadId, ptr(threadInfo.buffer as ArrayBuffer), THREAD_INFO_BYTES);
				if (read !== THREAD_INFO_BYTES) return null;
				return {
					cpuMs: Number(threadInfo.getBigUint64(0, true) + threadInfo.getBigUint64(8, true)) / 1e6,
					priority: threadInfo.getInt32(36, true),
					maxPriority: threadInfo.getInt32(44, true),
				};
			},
			footprintMb: () => {
				if (lib.proc_pid_rusage(process.pid, 0, ptr(rusage.buffer as ArrayBuffer)) !== 0) return null;
				return Math.round(Number(rusage.getBigUint64(72, true)) / 1024 / 1024);
			},
		};
	} catch (err) {
		log.warn("Thread scheduling is not readable", { error: String(err) });
		return null;
	}
}

/** Put the calling thread, the one that serves the UI, terminals and the CLI, ahead of what agents run. */
export function raiseAppThread(scheduling: ThreadScheduling | null): void {
	if (!scheduling) return;
	if (scheduling.raise()) log.info("App thread runs at user-interactive priority", { priority: scheduling.thread()?.priority });
	else log.warn("Could not raise the app thread's priority; a busy machine may slow the app down");
}
