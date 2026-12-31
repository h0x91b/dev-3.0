/**
 * What the OS says about a process beyond `ps`, one cheap system call each and no spawn: 1,100 processes take about
 * 12 ms for all of it. Every reader answers null where the platform or the process gives nothing.
 */
import { readFileSync, readdirSync, readlinkSync } from "node:fs";
import { createLogger } from "./logger";

const log = createLogger("process-facts");

export interface ProcessFacts {
	/** The `DEV3_TASK_ID` the process was started with. It survives a detach and a reparent. */
	taskEnv(pid: number): string | null;
	/** Its process group. */
	group(pid: number): number | null;
	cwd(pid: number): string | null;
	/** macOS: the app that answers for it. The only link from WebKit's XPC services, all children of launchd, to their app. */
	responsible(pid: number): number | null;
	/** What it has used since it started. A process of another user answers null on macOS. */
	counters(pid: number): ProcessCounters | null;
	/** CPU time each thread of this process has used, with its name. */
	threads(): Array<{ id: string; name: string; cpuMs: number }>;
}

export interface ProcessCounters {
	cpuMs: number;
	writtenBytes: number;
	/** On the machine's own clock: compare only with another process's. */
	startedMs: number;
	/** Memory it would give back, compressed and swapped pages included, which RSS leaves out. */
	memoryBytes: number;
}

const NOTHING: ProcessFacts = { counters: () => null, taskEnv: () => null, group: () => null, cwd: () => null, responsible: () => null, threads: () => [] };

const MARKER = "\0DEV3_TASK_ID=";

/** `block` starts with a NUL and holds NUL-separated `NAME=value` entries. */
function taskIdIn(block: Buffer): string | null {
	const at = block.indexOf(MARKER);
	if (at < 0) return null;
	const end = block.indexOf(0, at + MARKER.length);
	return block.toString("utf8", at + MARKER.length, end < 0 ? block.length : end) || null;
}

/** `KERN_PROCARGS2`: argc, the executable's path, NUL padding, the arguments, then the environment. */
function taskIdInProcArgs(block: Buffer): string | null {
	if (block.length < 4 || block.indexOf(MARKER) < 0) return null;
	let at = block.indexOf(0, 4);
	while (at >= 0 && at < block.length && block[at] === 0) at++;
	// An argument may quote the marker (`sh -c "DEV3_TASK_ID=… cmd"`), so the arguments are stepped over.
	for (let left = block.readInt32LE(0); left > 0 && at > 0; left--) at = block.indexOf(0, at) + 1;
	return at > 0 ? taskIdIn(block.subarray(at - 1)) : null;
}

async function macFacts(): Promise<ProcessFacts> {
	const { dlopen, FFIType: T, ptr } = await import("bun:ffi");
	const lib = dlopen("/usr/lib/libSystem.B.dylib", {
		sysctl: { args: [T.ptr, T.u32, T.ptr, T.ptr, T.ptr, T.u64], returns: T.i32 },
		getpgid: { args: [T.i32], returns: T.i32 },
		proc_pidinfo: { args: [T.i32, T.i32, T.u64, T.ptr, T.i32], returns: T.i32 },
		responsibility_get_pid_responsible_for_pid: { args: [T.i32], returns: T.i32 },
		proc_pid_rusage: { args: [T.i32, T.i32, T.ptr], returns: T.i32 },
		mach_timebase_info: { args: [T.ptr], returns: T.i32 },
	}).symbols;
	// `rusage_info_v2` in <sys/resource.h>; its times are Mach ticks, not nanoseconds.
	const RUSAGE_INFO_V2 = 2, RUSAGE_BYTES = 160;
	const USER_TIME = 16, SYSTEM_TIME = 24, FOOTPRINT = 72, STARTED = 80, DISK_WRITTEN = 152;
	const rusage = Buffer.alloc(RUSAGE_BYTES);
	const timebase = new Uint32Array(2);
	lib.mach_timebase_info(ptr(timebase));
	const msPerTick = timebase[0] / timebase[1] / 1e6;
	const CTL_KERN = 1, KERN_PROCARGS2 = 49;
	const PROC_PIDVNODEPATHINFO = 9, VNODE_PATHS_BYTES = 2352, CWD_OFFSET = 152, PATH_BYTES = 1024;
	const PROC_PIDTHREADID64INFO = 15, THREAD_BYTES = 112, THREAD_NAME_OFFSET = 48;
	const PROC_PIDLISTTHREADIDS = 28;
	const args = Buffer.alloc(1 << 20);
	const argsLength = new BigUint64Array(1);
	const mib = new Int32Array([CTL_KERN, KERN_PROCARGS2, 0]);
	const paths = Buffer.alloc(VNODE_PATHS_BYTES);
	const thread = Buffer.alloc(THREAD_BYTES);
	const text = (from: Buffer, start: number, end: number) => {
		const nul = from.indexOf(0, start);
		return from.toString("utf8", start, nul < 0 || nul > end ? end : nul);
	};
	return {
		taskEnv(pid) {
			mib[2] = pid;
			argsLength[0] = BigInt(args.length);
			if (lib.sysctl(ptr(mib), 3, ptr(args), ptr(argsLength), null, 0n) !== 0) return null;
			return taskIdInProcArgs(args.subarray(0, Number(argsLength[0])));
		},
		group: (pid) => {
			const group = lib.getpgid(pid);
			return group > 0 ? group : null;
		},
		cwd: (pid) => (lib.proc_pidinfo(pid, PROC_PIDVNODEPATHINFO, 0n, ptr(paths), paths.length) > 0 ? text(paths, CWD_OFFSET, CWD_OFFSET + PATH_BYTES) || null : null),
		responsible: (pid) => {
			const owner = lib.responsibility_get_pid_responsible_for_pid(pid);
			return owner > 0 ? owner : null;
		},
		counters(pid) {
			if (lib.proc_pid_rusage(pid, RUSAGE_INFO_V2, ptr(rusage)) !== 0) return null;
			const at = (offset: number) => Number(rusage.readBigUInt64LE(offset));
			return {
				cpuMs: (at(USER_TIME) + at(SYSTEM_TIME)) * msPerTick,
				writtenBytes: at(DISK_WRITTEN),
				startedMs: at(STARTED) * msPerTick,
				memoryBytes: at(FOOTPRINT),
			};
		},
		threads() {
			const ids = new BigUint64Array(1024);
			const count = lib.proc_pidinfo(process.pid, PROC_PIDLISTTHREADIDS, 0n, ptr(ids), ids.byteLength) / 8;
			return [...ids.subarray(0, Math.max(0, count))].flatMap((id) => {
				if (lib.proc_pidinfo(process.pid, PROC_PIDTHREADID64INFO, id, ptr(thread), THREAD_BYTES) !== THREAD_BYTES) return [];
				return [{ id: String(id), name: text(thread, THREAD_NAME_OFFSET, THREAD_BYTES), cpuMs: Number(thread.readBigUInt64LE(0) + thread.readBigUInt64LE(8)) / 1e6 }];
			});
		},
	};
}

function orNull<T>(read: () => T): T | null {
	try {
		return read();
	} catch {
		return null; // Gone, or another user's.
	}
}

/** The fields of a `/proc/…/stat` line after the name, which may itself hold spaces and brackets. */
const statFields = (path: string) => readFileSync(path, "utf8").replace(/^.*\) /s, "").split(" ");

function linuxFacts(): ProcessFacts {
	/** `utime` and `stime` count in USER_HZ, which Linux fixes at 100 for user space. */
	const TICK_MS = 10;
	return {
		taskEnv: (pid) => orNull(() => taskIdIn(Buffer.concat([Buffer.from([0]), readFileSync(`/proc/${pid}/environ`)]))),
		group: (pid) => orNull(() => Number(statFields(`/proc/${pid}/stat`)[2]) || null),
		cwd: (pid) => orNull(() => readlinkSync(`/proc/${pid}/cwd`)),
		counters: (pid) => orNull(() => {
			const stat = statFields(`/proc/${pid}/stat`);
			const status = readFileSync(`/proc/${pid}/status`, "utf8");
			const kb = (label: string) => Number(status.match(new RegExp(`^${label}:\\s+(\\d+) kB`, "m"))?.[1] ?? 0);
			const io = orNull(() => readFileSync(`/proc/${pid}/io`, "utf8"));
			return {
				cpuMs: (Number(stat[11]) + Number(stat[12])) * TICK_MS,
				writtenBytes: Number(io?.match(/^write_bytes: (\d+)/m)?.[1] ?? 0),
				startedMs: Number(stat[19]) * TICK_MS,
				memoryBytes: (kb("VmRSS") + kb("VmSwap")) * 1024,
			};
		}),
		responsible: () => null,
		threads: () => (orNull(() => readdirSync("/proc/self/task")) ?? []).flatMap((id) => {
			const read = orNull(() => {
				const fields = statFields(`/proc/self/task/${id}/stat`);
				return { id, name: readFileSync(`/proc/self/task/${id}/comm`, "utf8").trim(), cpuMs: (Number(fields[11]) + Number(fields[12])) * TICK_MS };
			});
			return read ? [read] : [];
		}),
	};
}

export async function bindProcessFacts(platform: NodeJS.Platform = process.platform): Promise<ProcessFacts> {
	if (platform === "linux") return linuxFacts();
	if (platform !== "darwin") return NOTHING;
	try {
		return await macFacts();
	} catch (err) {
		log.warn("Process facts are not readable; work is told apart by the process tree alone", { error: String(err) });
		return NOTHING;
	}
}
