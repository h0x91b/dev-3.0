import { createLogger } from "./logger";
import { PAGE_MEMORY_INTERVAL_MS, type PageMemoryCounters } from "../shared/page-memory";

// Page-memory log (h0x91b/dev-3.0#2370): this app's WebKit page and GPU footprints next to
// each page's own counters. Local daily log, macOS only, nothing sent anywhere; see
// decisions/2026/12/07/page-memory-sampler.md.

export type WebKitProcessKind = "page" | "gpu";

export interface WebKitProcess {
	pid: number;
	kind: WebKitProcessKind;
}

export interface ProcessFootprint {
	/** `phys_footprint` — what Activity Monitor calls Memory, GPU memory owned by the process included. */
	bytes: number;
	/** Highest footprint over the process's lifetime. */
	peakBytes: number;
}

export interface ProcessProbe {
	list(): WebKitProcess[];
	read(pid: number): ProcessFootprint | null;
}

interface Logger {
	info(message: string, extra?: Record<string, unknown>): void;
	warn(message: string, extra?: Record<string, unknown>): void;
}

const MB = 1024 * 1024;
const toMb = (bytes: number) => Math.round((bytes / MB) * 10) / 10;

/** Byte counters leave the host as megabytes so a log line stays readable. */
function formatCounters(counters: PageMemoryCounters): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(counters)) {
		if (key.endsWith("Bytes") && typeof value === "number") out[`${key.slice(0, -5)}Mb`] = toMb(value);
		else out[key] = value;
	}
	return out;
}

export function createPageMemorySampler(probe: ProcessProbe, log: Logger, intervalMs = PAGE_MEMORY_INTERVAL_MS) {
	const clients = new Map<string, { counters: PageMemoryCounters; at: number }>();
	let previous = new Map<number, { kind: WebKitProcessKind; footprint: ProcessFootprint }>();

	function recordCounters(clientId: string, counters: PageMemoryCounters, at = Date.now()): void {
		clients.delete(clientId); // re-insert, so the size cap below evicts the stalest client
		clients.set(clientId, { counters, at });
		// A closed window stops reporting; three missed reports and it leaves the log.
		for (const [id, entry] of clients) if (at - entry.at > 3 * intervalMs) clients.delete(id);
		if (clients.size > 16) clients.delete(clients.keys().next().value!);
	}

	function sample(at = Date.now()): void {
		const listed = probe.list();
		const alive = new Set(listed.map((process) => process.pid));
		const current = new Map<number, { kind: WebKitProcessKind; footprint: ProcessFootprint }>();
		for (const process of listed) {
			const footprint = probe.read(process.pid);
			if (footprint) current.set(process.pid, { kind: process.kind, footprint });
		}
		// A page WebKit killed for its size is what this log is for: say how big it was.
		// A listed pid whose read failed is not gone: carry its last numbers, but do not log them.
		const next = new Map(current);
		for (const [pid, last] of previous) {
			if (current.has(pid)) continue;
			if (alive.has(pid)) {
				next.set(pid, last);
				continue;
			}
			log.warn("WebKit process gone", {
				kind: last.kind, pid, lastMb: toMb(last.footprint.bytes), peakMb: toMb(last.footprint.peakBytes),
			});
		}
		previous = next;
		log.info("sample", {
			processes: [...current].map(([pid, { kind, footprint }]) => ({
				kind, pid, mb: toMb(footprint.bytes), peakMb: toMb(footprint.peakBytes),
			})),
			pages: [...clients.values()].map(({ counters, at: reportedAt }) => ({
				reportAgeSec: Math.round((at - reportedAt) / 1000), ...formatCounters(counters),
			})),
		});
	}

	return { recordCounters, sample };
}

// --- macOS probe -------------------------------------------------------------

/** `RUSAGE_INFO_V4`: phys_footprint and lifetime_max_phys_footprint offsets in `rusage_info_v4`. */
const RUSAGE_INFO_V4 = 4;
const RUSAGE_V4_SIZE = 296;
const PHYS_FOOTPRINT_OFFSET = 72;
const LIFETIME_MAX_FOOTPRINT_OFFSET = 240;

// WebKit's XPC services are launchd's children, but macOS records the app responsible for
// them; matching our own responsible pid skips Safari and other apps' WebKit processes.
export async function createMacProcessProbe(): Promise<ProcessProbe | null> {
	if (process.platform !== "darwin") return null;
	try {
		const { dlopen, FFIType, ptr } = await import("bun:ffi");
		const lib = dlopen("/usr/lib/libSystem.B.dylib", {
			proc_pid_rusage: { args: [FFIType.i32, FFIType.i32, FFIType.ptr], returns: FFIType.i32 },
			proc_listallpids: { args: [FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
			proc_name: { args: [FFIType.i32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
			proc_pidpath: { args: [FFIType.i32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
			responsibility_get_pid_responsible_for_pid: { args: [FFIType.i32], returns: FFIType.i32 },
		});
		const sym = lib.symbols;
		const self = sym.responsibility_get_pid_responsible_for_pid(process.pid);
		if (self <= 0) return null;
		const usage = new Uint8Array(RUSAGE_V4_SIZE);
		const usageView = new DataView(usage.buffer);
		const name = new Uint8Array(64);
		const path = new Uint8Array(4096);
		// macOS holds us responsible for a task's Playwright too, whose WebKit is its own copy.
		const isSystemCopy = (pid: number) => decoder.decode(path.subarray(0, Math.max(0, sym.proc_pidpath(pid, ptr(path), path.byteLength)))).startsWith("/System/");
		const decoder = new TextDecoder();
		let pids = new Int32Array(4096);
		return {
			list() {
				let count = sym.proc_listallpids(ptr(pids), pids.byteLength);
				if (count >= pids.length) {
					pids = new Int32Array(count * 2);
					count = sym.proc_listallpids(ptr(pids), pids.byteLength);
				}
				const found: WebKitProcess[] = [];
				for (let i = 0; i < count; i++) {
					const pid = pids[i];
					if (pid <= 0) continue;
					const length = sym.proc_name(pid, ptr(name), name.byteLength);
					if (length <= 0) continue;
					const processName = decoder.decode(name.subarray(0, length));
					const kind = processName === "com.apple.WebKit.WebContent" ? "page"
						: processName === "com.apple.WebKit.GPU" ? "gpu" : null;
					if (kind && sym.responsibility_get_pid_responsible_for_pid(pid) === self && isSystemCopy(pid)) found.push({ pid, kind });
				}
				return found;
			},
			read(pid) {
				if (sym.proc_pid_rusage(pid, RUSAGE_INFO_V4, ptr(usage)) !== 0) return null;
				return {
					bytes: Number(usageView.getBigUint64(PHYS_FOOTPRINT_OFFSET, true)),
					peakBytes: Number(usageView.getBigUint64(LIFETIME_MAX_FOOTPRINT_OFFSET, true)),
				};
			},
		};
	} catch {
		return null;
	}
}

// --- wiring ------------------------------------------------------------------

let sampler: ReturnType<typeof createPageMemorySampler> | null = null;

/** Start sampling this app's WebKit processes. A no-op off macOS or without FFI. */
export async function startPageMemorySampler(): Promise<void> {
	if (sampler) return;
	const probe = await createMacProcessProbe();
	if (!probe) return;
	const log = createLogger("page-memory");
	const created = createPageMemorySampler(probe, log);
	sampler = created;
	const tick = () => {
		try { created.sample(); } catch (error) { log.warn("sample failed", { error: String(error) }); }
	};
	setTimeout(tick, 60_000).unref?.();
	setInterval(tick, PAGE_MEMORY_INTERVAL_MS).unref?.();
}

export function recordPageMemoryCounters(clientId: string, counters: PageMemoryCounters): void {
	sampler?.recordCounters(clientId, counters);
}
