import { describe, expect, it } from "vitest";
import { ParserEventQueue } from "../parser-queue";

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

describe("ParserEventQueue", () => {
	it("copies enqueued chunks so a reused callback buffer cannot mutate the queue", () => {
		const queue = new ParserEventQueue();
		const buffer = bytes("abc");
		queue.enqueueOutput(buffer);
		buffer[0] = 0x7a;
		const [event] = queue.drain();
		expect(event.kind).toBe("output");
		expect(new TextDecoder().decode((event as { bytes: Uint8Array }).bytes)).toBe("abc");
	});

	it("drops a chunk that would exceed the byte cap and counts it explicitly", () => {
		const queue = new ParserEventQueue(8);
		expect(queue.enqueueOutput(bytes("12345"))).toBe(true);
		expect(queue.enqueueOutput(bytes("6789"))).toBe(false);
		expect(queue.overflowed).toBe(true);
		expect(queue.overflow).toEqual({ droppedChunks: 1, droppedBytes: 4, droppedResizes: 0 });
		// The already-queued chunk is untouched.
		const drained = queue.drain();
		expect(drained).toHaveLength(1);
		expect(drained[0].seq).toBe(1);
	});
});

