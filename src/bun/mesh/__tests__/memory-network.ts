import { randomBytes } from "node:crypto";
import type { SidecarStart } from "../sidecar-protocol";
import type { MeshTransport, TransportEvents } from "../transport";

interface End {
	transport: MemoryTransport;
	conn: number;
}

/** A network in memory: whoever starts with one topic can be connected, and a test may touch the bytes on the way. */
export class MemoryNetwork {
	readonly members: MemoryTransport[] = [];
	/** Sees every chunk; returns what arrives, or null to lose it. */
	tamper: (bytes: Buffer, from: MemoryTransport) => Buffer | null = (bytes) => bytes;

	join(key: Uint8Array): MemoryTransport {
		const transport = new MemoryTransport(this, Buffer.from(key).toString("hex"));
		this.members.push(transport);
		return transport;
	}

	/** `raw`: the numbers both ends have for the tunnel it runs through; none for a direct connection. */
	connect(from: MemoryTransport, to: MemoryTransport, raw: number | null = null): void {
		const handshakeHash = randomBytes(64);
		const ends: [End, End] = [{ transport: from, conn: ++this.lastConn }, { transport: to, conn: ++this.lastConn }];
		from.ends.set(ends[0].conn, ends[1]);
		to.ends.set(ends[1].conn, ends[0]);
		to.events.opened({ conn: ends[1].conn, key: from.key, initiator: false, handshakeHash, raw });
		from.events.opened({ conn: ends[0].conn, key: to.key, initiator: true, handshakeHash, raw });
	}

	private lastConn = 0;
}

export class MemoryTransport implements MeshTransport {
	readonly ends = new Map<number, End>();
	input!: SidecarStart;
	events!: TransportEvents;

	constructor(private readonly network: MemoryNetwork, readonly key: string) {}

	start(input: SidecarStart, events: TransportEvents): void {
		this.input = input;
		this.events = events;
	}

	send(conn: number, bytes: Uint8Array): boolean {
		const other = this.ends.get(conn);
		if (!other) return false;
		const arrived = this.network.tamper(Buffer.from(bytes), this);
		if (arrived) queueMicrotask(() => other.transport.ends.has(other.conn) && other.transport.events.data(other.conn, arrived));
		return true;
	}

	close(conn: number): void {
		const other = this.ends.get(conn);
		if (!other) return;
		this.ends.delete(conn);
		other.transport.ends.delete(other.conn);
		this.events.closed(conn);
		other.transport.events.closed(other.conn);
	}

	closeAll(): void {
		for (const conn of [...this.ends.keys()]) this.close(conn);
	}

	member(): void {}
	consumed(): void {}
	refresh(): void {}
	rawOpen(): void {}
	rawReceived(): void {}
	rawConsumed(): void {}
	rawClose(): void {}
	publish(): void {}
	lookup(): void {}
	async stop(): Promise<void> {
		this.closeAll();
	}
}
