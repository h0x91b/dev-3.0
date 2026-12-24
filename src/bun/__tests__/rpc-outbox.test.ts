import { describe, expect, it, vi } from "vitest";
import { MAX_WAITING_BYTES, RPC_SOCKET_OVERLOADED_CLOSE_CODE, RpcOutbox } from "../rpc-outbox";

const MB = 1024 * 1024;

/** Bun 1.4.5 as measured: any size into an empty buffer, and 0 = dropped while more than 16 MB waits. */
class SlowSocket {
	readyState = 1;
	received: string[] = [];
	dropped = 0;
	buffered = 0;
	close = vi.fn(() => { this.readyState = 3; });
	send(data: string): number {
		if (this.buffered > 16 * MB) { this.dropped++; return 0; }
		this.received.push(data);
		this.buffered += data.length;
		return -1;
	}
	getBufferedAmount(): number { return this.buffered; }
	read(bytes: number): void { this.buffered = Math.max(0, this.buffered - bytes); }
}

function drainAll(ws: SlowSocket, outbox: RpcOutbox): void {
	for (let i = 0; i < 1000; i++) { ws.read(4 * MB); outbox.flush(); }
}

describe("RpcOutbox", () => {
	it("delivers a 60 MB answer and everything behind it, in order, without a drop or a close", () => {
		const ws = new SlowSocket();
		const outbox = new RpcOutbox(ws);
		const board = "b".repeat(60 * MB);
		outbox.send(board);
		for (let i = 0; i < 50; i++) outbox.send(`small-${i}`);
		outbox.send(board);
		outbox.send("last");
		expect(ws.received).toHaveLength(1);
		drainAll(ws, outbox);
		expect(ws.dropped).toBe(0);
		expect(ws.close).not.toHaveBeenCalled();
		expect(ws.received.map((data) => (data.length > 100 ? "board" : data)))
			.toEqual(["board", ...Array.from({ length: 50 }, (_, i) => `small-${i}`), "board", "last"]);
	});

	it("refuses an answer there is no room for and stays connected; a push without room closes the socket", () => {
		const ws = new SlowSocket();
		ws.buffered = 20 * MB;
		const onOverloaded = vi.fn();
		const outbox = new RpcOutbox(ws, onOverloaded);
		const half = "h".repeat(MAX_WAITING_BYTES / 2);
		outbox.send(half);
		outbox.send(half);
		outbox.send("answer", () => "refused");
		expect(ws.close).not.toHaveBeenCalled();
		drainAll(ws, outbox);
		expect(ws.received[ws.received.length - 1]).toBe("refused");

		ws.buffered = 20 * MB;
		outbox.send(half);
		outbox.send(half);
		outbox.send("push");
		expect(ws.close).toHaveBeenCalledWith(RPC_SOCKET_OVERLOADED_CLOSE_CODE, expect.any(String));
		expect(onOverloaded).toHaveBeenCalledTimes(2);
	});

	it("frees what a gone page never received", () => {
		const ws = new SlowSocket();
		ws.buffered = 20 * MB;
		const outbox = new RpcOutbox(ws);
		outbox.send("waiting");
		outbox.dispose();
		outbox.send("late");
		drainAll(ws, outbox);
		expect(ws.received).toEqual([]);
	});
});
