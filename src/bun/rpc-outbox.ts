/**
 * Everything one browser RPC socket has still to receive, in order.
 *
 * Bun accepts one message of any size into an empty send buffer, but while more than `backpressureLimit` (16 MB) waits
 * there `send` returns 0 and DROPS the packet, however small. So packets wait here and move on as the buffer drains.
 * Order is never changed: a push made after an answer must not overtake it.
 * See `decisions/2026/12/24/remote-rpc-outbox.md`.
 */

export const RPC_SOCKET_OVERLOADED_CLOSE_CODE = 4008;

/** Below this many buffered bytes the socket takes the next packet. Far under Bun's limit, so nothing is dropped. */
const REFILL_BELOW_BYTES = 1024 * 1024;
/** What may wait for one page before a further answer is refused; only a page that stopped reading gets here. */
export const MAX_WAITING_BYTES = 256 * 1024 * 1024;

export interface OutboxSocket {
	/** 1 = OPEN, as on Bun's ServerWebSocket. */
	readyState?: number;
	send(data: string): number;
	close(code?: number, reason?: string): void;
	getBufferedAmount(): number;
}

export class RpcOutbox {
	private waiting: string[] = [];
	private waitingBytes = 0;
	private closed = false;

	constructor(private readonly ws: OutboxSocket, private readonly onOverloaded?: (waitingBytes: number) => void) {}

	/**
	 * `refusal` builds the short answer that replaces a packet there is no room for, so the request fails readably and
	 * the page stays connected. Without one (a push) the socket is closed: the page would silently miss a change.
	 */
	send(packet: string, refusal?: () => string): void {
		if (this.closed) return;
		if (this.waitingBytes + packet.length > MAX_WAITING_BYTES) {
			this.onOverloaded?.(this.waitingBytes + packet.length);
			if (!refusal) return this.closeOverloaded();
			packet = refusal();
		}
		this.waiting.push(packet);
		this.waitingBytes += packet.length;
		this.flush();
	}

	/** Call from the socket's `drain`. */
	flush(): void {
		while (!this.closed && this.waiting.length > 0) {
			if (this.ws.getBufferedAmount() >= REFILL_BELOW_BYTES) return;
			const packet = this.waiting.shift()!;
			this.waitingBytes -= packet.length;
			let status: number;
			try {
				status = this.ws.send(packet);
			} catch {
				return this.dispose();
			}
			if (status === 0) return this.closeOverloaded();
		}
	}

	/** The socket is gone: free what it never received. */
	dispose(): void {
		this.closed = true;
		this.waiting = [];
		this.waitingBytes = 0;
	}

	private closeOverloaded(): void {
		const open = this.ws.readyState === undefined || this.ws.readyState === 1;
		this.dispose();
		if (!open) return;
		try {
			this.ws.close(RPC_SOCKET_OVERLOADED_CLOSE_CODE, "This page stopped reading; reconnect");
		} catch {
			/* already closing */
		}
	}
}
