/** macOS counters read without starting a process: a bench that spawns `ps` every second measures itself. */
import { dlopen, FFIType, ptr } from "bun:ffi";
import { loadavg } from "node:os";

const proc = dlopen("/usr/lib/libproc.dylib", {
	proc_pid_rusage: { args: [FFIType.i32, FFIType.i32, FFIType.ptr], returns: FFIType.i32 },
	proc_pidinfo: { args: [FFIType.i32, FFIType.i32, FFIType.u64, FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
});
const system = dlopen("/usr/lib/libSystem.dylib", {
	sysctlbyname: { args: [FFIType.cstring, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.u64], returns: FFIType.i32 },
	mach_timebase_info: { args: [FFIType.ptr], returns: FFIType.i32 },
});

const RUSAGE_V4 = 4;
const THREAD_INFO = 5;
const THREAD_LIST = 6;
const THREAD_INFO_BYTES = 112;

const timebase = new Uint32Array(2);
system.symbols.mach_timebase_info(ptr(timebase));
const tickMs = timebase[0] / timebase[1] / 1e6;

const usage = new BigUint64Array(64);

/** Memory footprint (what Activity Monitor shows), CPU time since start, and that of finished children; null once the process is gone. */
export function processUsage(pid: number): { mb: number; cpuMs: number; childCpuMs: number } | null {
	if (proc.symbols.proc_pid_rusage(pid, RUSAGE_V4, ptr(usage)) !== 0) return null;
	return { mb: Number(usage[9]) / 1_048_576, cpuMs: Number(usage[2] + usage[3]) * tickMs, childCpuMs: Number(usage[12] + usage[13]) * tickMs };
}

const threadIds = new BigUint64Array(4_096);
const threadInfo = new Uint8Array(THREAD_INFO_BYTES);
const threadView = new DataView(threadInfo.buffer);
const decoder = new TextDecoder();

/** CPU time of each live thread. The first is the process's main thread; dev3 names its chat workers `dev3-harness`. */
export function threadCpu(pid: number): { id: string; name: string; cpuMs: number }[] {
	const count = proc.symbols.proc_pidinfo(pid, THREAD_LIST, 0n, ptr(threadIds), threadIds.byteLength) / 8;
	const threads: { id: string; name: string; cpuMs: number }[] = [];
	for (let index = 0; index < count; index++) {
		if (proc.symbols.proc_pidinfo(pid, THREAD_INFO, threadIds[index], ptr(threadInfo), THREAD_INFO_BYTES) !== THREAD_INFO_BYTES) continue;
		const name = decoder.decode(threadInfo.subarray(48)).split("\0")[0];
		threads.push({ id: String(threadIds[index]), name: index === 0 ? "main" : name, cpuMs: Number(threadView.getBigUint64(0, true) + threadView.getBigUint64(8, true)) / 1e6 });
	}
	return threads;
}

function sysctl(name: string): number {
	const value = new Int32Array(2);
	const size = new BigUint64Array([4n]);
	return system.symbols.sysctlbyname(Buffer.from(`${name}\0`), ptr(value), ptr(size), null, 0) === 0 ? value[0] : -1;
}

export interface MachineState {
	load1: number;
	/** The system's own estimate of memory still available, in percent. */
	memoryFreePct: number;
	/** 1 normal, 2 warning, 4 critical. */
	memoryPressure: number;
	swapUsedMb: number;
}

function swapUsedMb(): number {
	const swap = new BigUint64Array(4);
	const size = new BigUint64Array([32n]);
	return system.symbols.sysctlbyname(Buffer.from("vm.swapusage\0"), ptr(swap), ptr(size), null, 0) === 0 ? Math.round(Number(swap[2]) / 1_048_576) : 0;
}

export function machineState(): MachineState {
	return { load1: Math.round(loadavg()[0] * 10) / 10, memoryFreePct: sysctl("kern.memorystatus_level"), memoryPressure: sysctl("kern.memorystatus_vm_pressure_level"), swapUsedMb: swapUsedMb() };
}

/** Lateness of a short timer, as { at, ms } for every tick later than `floorMs`; `max` since the last call. */
export function watchLoop(floorMs: number, onLate: (at: number, ms: number) => void): () => number {
	const EVERY = 10;
	let last = performance.now();
	let max = 0;
	setInterval(() => {
		const now = performance.now();
		const late = now - last - EVERY;
		last = now;
		max = Math.max(max, late);
		if (late >= floorMs) onLate(Date.now(), late);
	}, EVERY);
	return () => {
		const result = Math.max(0, max);
		max = 0;
		return result;
	};
}
