// macOS: Electrobun's native layer turns SIGTERM/SIGINT into a Cmd+Q-style quit request.
// A kqueue signal filter counts them anyway, so the quit gate can tell a signal from Cmd+Q.
// See decisions/2026/12/05/macos-quit-cannot-leave-an-orphan.md.

import { createLogger } from "./logger";

const log = createLogger("signal-quit-watch");

const SIGINT = 2;
const SIGTERM = 15;
const EVFILT_SIGNAL = -6;
const EV_ADD = 0x1;
const EV_CLEAR = 0x20;
/** `struct kevent` on 64-bit macOS: ident, filter, flags, fflags, data, udata. */
export const KEVENT_SIZE = 32;

export type QuitSignal = "SIGINT" | "SIGTERM";

export interface KqueueApi {
	kqueue(): number;
	close(fd: number): number;
	/** `kevent(kq, changelist, nchanges, eventlist, nevents, timeout)`; a null timeout blocks. */
	kevent(kq: number, changes: Uint8Array | null, nChanges: number, events: Uint8Array | null, nEvents: number, timeout: Uint8Array | null): number;
}

export interface SignalQuitWatch {
	/** The signal received since the last call, or null. Never blocks. */
	consume(): QuitSignal | null;
}

export function encodeSignalChange(signal: number): Uint8Array {
	const bytes = new Uint8Array(KEVENT_SIZE);
	const view = new DataView(bytes.buffer);
	view.setBigUint64(0, BigInt(signal), true);
	view.setInt16(8, EVFILT_SIGNAL, true);
	view.setUint16(10, EV_ADD | EV_CLEAR, true);
	return bytes;
}

/** Signal numbers with a non-zero count among the first `count` returned events. */
export function decodeSignalEvents(events: Uint8Array, count: number): number[] {
	const view = new DataView(events.buffer, events.byteOffset, events.byteLength);
	const seen: number[] = [];
	for (let i = 0; i < count; i++) {
		const base = i * KEVENT_SIZE;
		if (view.getInt16(base + 8, true) !== EVFILT_SIGNAL) continue;
		if (view.getBigInt64(base + 16, true) <= 0n) continue;
		seen.push(Number(view.getBigUint64(base, true)));
	}
	return seen;
}

/** Null when the kqueue cannot be set up; the gate then keeps asking, as before. */
export function createSignalQuitWatch(api: KqueueApi): SignalQuitWatch | null {
	const kq = api.kqueue();
	if (kq < 0) {
		log.warn("kqueue() failed; signals will be treated like Cmd+Q", { result: kq });
		return null;
	}
	for (const signal of [SIGINT, SIGTERM]) {
		const result = api.kevent(kq, encodeSignalChange(signal), 1, null, 0, null);
		if (result < 0) {
			log.warn("Could not watch a quit signal; signals will be treated like Cmd+Q", { signal, result });
			api.close(kq);
			return null;
		}
	}
	const events = new Uint8Array(KEVENT_SIZE * 2);
	const zeroTimeout = new Uint8Array(16);
	return {
		consume() {
			const count = api.kevent(kq, null, 0, events, 2, zeroTimeout);
			if (count <= 0) return null;
			const seen = decodeSignalEvents(events, count);
			if (seen.includes(SIGTERM)) return "SIGTERM";
			if (seen.includes(SIGINT)) return "SIGINT";
			return null;
		},
	};
}

/** macOS only: other platforms return null and keep their current quit path. */
export async function installSignalQuitWatch(platform: NodeJS.Platform = process.platform): Promise<SignalQuitWatch | null> {
	if (platform !== "darwin") return null;
	try {
		const { dlopen, FFIType, ptr } = await import("bun:ffi");
		const lib = dlopen("libSystem.B.dylib", {
			kqueue: { args: [], returns: FFIType.i32 },
			close: { args: [FFIType.i32], returns: FFIType.i32 },
			kevent: { args: [FFIType.i32, FFIType.ptr, FFIType.i32, FFIType.ptr, FFIType.i32, FFIType.ptr], returns: FFIType.i32 },
		});
		const toPtr = (bytes: Uint8Array | null) => (bytes ? ptr(bytes) : null);
		return createSignalQuitWatch({
			kqueue: () => lib.symbols.kqueue(),
			close: (fd) => lib.symbols.close(fd),
			kevent: (kq, changes, nChanges, events, nEvents, timeout) =>
				lib.symbols.kevent(kq, toPtr(changes), nChanges, toPtr(events), nEvents, toPtr(timeout)),
		});
	} catch (err) {
		log.warn("Signal quit watch unavailable; signals will be treated like Cmd+Q", { error: String(err) });
		return null;
	}
}
