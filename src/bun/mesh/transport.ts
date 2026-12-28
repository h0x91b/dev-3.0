import type { SidecarStart } from "./sidecar-protocol";

/** What the mesh needs from a network. The sidecar is one; tests use one in memory. */
export interface MeshTransport {
	start(input: SidecarStart, events: TransportEvents): void;
	/** False when the connection is gone or its queue is full: nothing was sent then. `spare` bytes of the queue are left to others. */
	send(conn: number, bytes: Uint8Array, spare?: number): boolean;
	/** The bytes of one `data` event are dealt with, more may come. */
	consumed(conn: number, bytes: number): void;
	close(conn: number): void;
	/** This connection belongs to the group: it is never closed to make room for another. */
	member(conn: number): void;
	refresh(): void;
	/** Encrypts a stream carried outside the transport, and reports it as `opened` once the other key is proven. */
	rawOpen(raw: number, initiator: boolean): void;
	rawReceived(raw: number, bytes: Uint8Array): void;
	rawConsumed(raw: number, bytes: number): void;
	rawClose(raw: number): void;
	publish(seed: string, value: Uint8Array, seq: number): void;
	lookup(key: string): void;
	stop(): Promise<void>;
}

export interface OpenedConnection {
	conn: number;
	/** The other device's public key, hex. Proven by Noise. */
	key: string;
	initiator: boolean;
	handshakeHash: Buffer;
	/** The outside stream it runs over; null for a direct connection. */
	raw: number | null;
}

export interface TransportEvents {
	network(state: { online: boolean; randomized: boolean; helping: boolean }): void;
	attempt(key: string, outcome: { state: "connecting" } | { state: "failed"; code: string }): void;
	opened(connection: OpenedConnection): void;
	data(conn: number, bytes: Buffer): void;
	closed(conn: number): void;
	rawSend(raw: number, bytes: Buffer): void;
	rawClosed(raw: number): void;
	record(key: string, value: Buffer): void;
}
