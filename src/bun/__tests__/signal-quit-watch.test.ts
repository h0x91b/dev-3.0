import { describe, expect, it, vi } from "vitest";
import { KEVENT_SIZE, createSignalQuitWatch, decodeSignalEvents, encodeSignalChange, installSignalQuitWatch, type KqueueApi } from "../signal-quit-watch";

/** A fake kqueue: tests queue signal counts, `kevent` with an event list drains them. */
function fakeKqueue(opts: { kq?: number; registerResults?: number[] } = {}) {
	const pending = new Map<number, number>();
	const registered: number[] = [];
	const closed: number[] = [];
	const api: KqueueApi = {
		kqueue: () => opts.kq ?? 7,
		close: (fd) => {
			closed.push(fd);
			return 0;
		},
		kevent: vi.fn((_kq, changes, nChanges, events, nEvents) => {
			if (changes && nChanges > 0) {
				registered.push(Number(new DataView(changes.buffer).getBigUint64(0, true)));
				return opts.registerResults?.[registered.length - 1] ?? 0;
			}
			if (!events) return 0;
			let n = 0;
			for (const [signal, count] of pending) {
				if (n >= nEvents) break;
				const view = new DataView(events.buffer, n * KEVENT_SIZE, KEVENT_SIZE);
				view.setBigUint64(0, BigInt(signal), true);
				view.setInt16(8, -6, true);
				view.setBigInt64(16, BigInt(count), true);
				n++;
			}
			pending.clear();
			return n;
		}),
	};
	return { api, registered, closed, send: (signal: number) => pending.set(signal, (pending.get(signal) ?? 0) + 1) };
}

describe("signal-quit-watch", () => {
	it("round-trips a kevent record for a signal", () => {
		const change = encodeSignalChange(15);
		const view = new DataView(change.buffer);
		view.setBigInt64(16, 2n, true);
		expect(decodeSignalEvents(change, 1)).toEqual([15]);
	});

	it("watches SIGINT and SIGTERM and reports nothing until one arrives", () => {
		const kq = fakeKqueue();
		const watch = createSignalQuitWatch(kq.api);
		expect(kq.registered).toEqual([2, 15]);
		expect(watch?.consume()).toBeNull();
	});

	it("reports a signal once, then forgets it", () => {
		const kq = fakeKqueue();
		const watch = createSignalQuitWatch(kq.api)!;
		kq.send(15);
		kq.send(15);
		expect(watch.consume()).toBe("SIGTERM");
		expect(watch.consume()).toBeNull();
		kq.send(2);
		expect(watch.consume()).toBe("SIGINT");
	});

	it("gives up cleanly when kqueue or registration fails", () => {
		expect(createSignalQuitWatch(fakeKqueue({ kq: -1 }).api)).toBeNull();
		const failsFirst = fakeKqueue({ registerResults: [-1] });
		expect(createSignalQuitWatch(failsFirst.api)).toBeNull();
		expect(failsFirst.closed).toEqual([7]);
	});

	it("closes the kqueue when SIGINT registers but SIGTERM does not", () => {
		const kq = fakeKqueue({ registerResults: [0, -1] });
		expect(createSignalQuitWatch(kq.api)).toBeNull();
		expect(kq.registered).toEqual([2, 15]);
		expect(kq.closed).toEqual([7]);
	});

	it("keeps the kqueue open when both signals register", () => {
		const kq = fakeKqueue();
		expect(createSignalQuitWatch(kq.api)).not.toBeNull();
		expect(kq.closed).toEqual([]);
	});

	it("is macOS-only", async () => {
		await expect(installSignalQuitWatch("linux")).resolves.toBeNull();
		await expect(installSignalQuitWatch("win32")).resolves.toBeNull();
	});
});
