/**
 * Everything one browser RPC socket has still to receive, in order.
 *
 * Bun accepts one message of any size into an empty send buffer, but while more than `backpressureLimit` (16 MB) waits
 * there `send` returns 0 and DROPS the packet, however small. So packets wait here and move on as the buffer drains.
 * Order is never changed: a push made after an answer must not overtake it.
 * See `decisions/2026/12/24/remote-rpc-outbox.md`; gzip: `2026/12/25/finished-tasks-as-cards-in-browser.md`.
 */
import { gzip } from "node:zlib";

export const RPC_SOCKET_OVERLOADED_CLOSE_CODE = 4008;

/** Below this many buffered bytes the socket takes the next packet. Far under Bun's limit, so nothing is dropped. */
const REFILL_BELOW_BYTES = 1024 * 1024;
/** What may wait for one page before a further answer is refused; only a page that stopped reading gets here. */
export const MAX_WAITING_BYTES = 256 * 1024 * 1024;
/** A smaller packet is not worth the round trip through the compressor. */
export const GZIP_FROM_BYTES = 64 * 1024;

export interface OutboxSocket {
	/** 1 = OPEN, as on Bun's ServerWebSocket. */
	readyState?: number;
	send(data: string | Uint8Array): number;
	close(code?: number, reason?: string): void;
	getBufferedAmount(): number;
}

interface Waiting {
	size: number;
	/** Null while the packet is being compressed: everything behind it waits too. */
	data: string | Uint8Array | null;
}

export interface OutboxOptions {
	/** The page asked for gzip frames (`RPC_GZIP_PARAM`); an older page gets plain text whatever the size. */
	gzip: boolean;
	onOverloaded?: (waitingBytes: number) => void;
}

function compress(packet: string): Promise<string | Uint8Array> {
	return new Promise((resolve) => gzip(packet, { level: 1 }, (err, packed) => resolve(err ? packet : packed)));
}

export class RpcOutbox {
	private waiting: Waiting[] = [];
	private waitingBytes = 0;
	private closed = false;

	constructor(private readonly ws: OutboxSocket, private readonly options: OutboxOptions) {}

	/**
	 * `refusal` builds the short answer that replaces a packet there is no room for, so the request fails readably and
	 * the page stays connected. Without one (a push) the socket is closed: the page would silently miss a change.
	 */
	send(packet: string, refusal?: () => string): void {
		if (this.closed) return;
		if (this.waitingBytes + packet.length > MAX_WAITING_BYTES) {
			this.options.onOverloaded?.(this.waitingBytes + packet.length);
			if (!refusal) return this.closeOverloaded();
			packet = refusal();
		}
		const entry: Waiting = { size: packet.length, data: packet };
		this.waiting.push(entry);
		this.waitingBytes += entry.size;
		if (this.options.gzip && packet.length >= GZIP_FROM_BYTES) {
			entry.data = null;
			void compress(packet).then((data) => {
				entry.data = data;
				this.flush();
			});
		}
		this.flush();
	}

	/** Call from the socket's `drain`. */
	flush(): void {
		while (!this.closed && this.waiting.length > 0) {
			const { data, size } = this.waiting[0]!;
			if (data === null || this.ws.getBufferedAmount() >= REFILL_BELOW_BYTES) return;
			this.waiting.shift();
			this.waitingBytes -= size;
			let status: number;
			try {
				status = this.ws.send(data);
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
