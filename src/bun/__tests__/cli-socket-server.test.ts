import { describe, it, expect, beforeEach } from "vitest";
import { flushAndEnd, pendingWrites, type FlushableSocket } from "../socket-backpressure";

/**
 * Creates a mock socket that simulates Bun's partial-write behavior.
 * `maxBytesPerWrite` controls how many bytes socket.write() accepts per call
 * (simulates socket buffer backpressure).
 */
function createMockSocket(maxBytesPerWrite = Infinity): FlushableSocket & {
	written: Buffer[];
	ended: boolean;
	totalBytesWritten: number;
} {
	const mock = {
		written: [] as Buffer[],
		ended: false,
		totalBytesWritten: 0,
		write(data: Buffer): number {
			const toWrite = Math.min(data.length, maxBytesPerWrite);
			if (toWrite > 0) {
				mock.written.push(Buffer.from(data.subarray(0, toWrite)));
				mock.totalBytesWritten += toWrite;
			}
			return toWrite;
		},
		end(): void {
			mock.ended = true;
		},
	};
	return mock;
}

beforeEach(() => {
	pendingWrites.clear();
});

describe("flushAndEnd", () => {
	it("buffers the remainder on a partial, zero-byte, or mid-character write and does not end", () => {
		const cases: Array<[number, string]> = [
			[10, '{"id":"abc","ok":true,"data":"hello world"}\n'],
			// Full backpressure.
			[0, '{"ok":true}\n'],
			// Byte 15 lands in the middle of a 2-byte Cyrillic character.
			[15, '{"title":"Привет мир"}\n'],
		];
		for (const [accepts, data] of cases) {
			const socket = createMockSocket(accepts);
			flushAndEnd(socket, data);

			expect(socket.ended, `accepts ${accepts}`).toBe(false);
			expect(pendingWrites.has(socket)).toBe(true);
			const pending = pendingWrites.get(socket)!;
			expect(pending.shouldEnd).toBe(true);
			expect(socket.totalBytesWritten).toBe(accepts);
			expect(pending.buffer.length).toBe(Buffer.from(data, "utf-8").length - accepts);
		}
	});
});

