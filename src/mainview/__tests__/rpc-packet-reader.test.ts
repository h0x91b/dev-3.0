// @vitest-environment node
import { gzipSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { createPacketReader } from "../rpc-packet-reader";

function gz(text: string): ArrayBuffer {
	const packed = gzipSync(text);
	const buffer = new ArrayBuffer(packed.length);
	new Uint8Array(buffer).set(packed);
	return buffer;
}

describe("createPacketReader", () => {
	it("hands plain packets on at once", () => {
		const seen: string[] = [];
		createPacketReader((text) => seen.push(text), vi.fn())("a");
		expect(seen).toEqual(["a"]);
	});

	it("never lets a later packet overtake a compressed one, and survives one it cannot unpack", async () => {
		const seen: string[] = [];
		const onUnreadable = vi.fn();
		const read = createPacketReader((text) => seen.push(text.slice(0, 5)), onUnreadable);
		read(gz("board".repeat(100_000)));
		read("push1");
		read(new ArrayBuffer(8));
		read(gz("again"));
		read("push2");
		expect(seen).toEqual([]);
		await vi.waitFor(() => expect(seen).toEqual(["board", "push1", "again", "push2"]));
		expect(onUnreadable).toHaveBeenCalledTimes(1);
		read("push3");
		expect(seen[seen.length - 1]).toBe("push3");
	});
});
