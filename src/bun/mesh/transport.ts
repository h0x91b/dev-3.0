import type { SidecarStart } from "./sidecar-protocol";

/** What the mesh needs from a network. The sidecar is one; tests use one in memory. */
export interface MeshTransport {
	start(input: SidecarStart, events: TransportEvents): void;
	/** False when the connection is gone or its queue is full: nothing was sent then. */
	send(conn: number, bytes: Uint8Array): boolean;
	/** The bytes of one `data` event are dealt with, more may come. */
	consumed(conn: number, bytes: number): void;
	close(conn: number): void;
	/** This connection belongs to the group: it is never closed to make room for another. */
	member(conn: number): void;
	refresh(): void;
	stop(): Promise<void>;
}

export interface OpenedConnection {
	conn: number;
	/** The other device's public key, hex. Proven by Noise. */
	key: string;
	initiator: boolean;
	handshakeHash: Buffer;
}

export interface TransportEvents {
	network(state: { online: boolean; randomized: boolean; helping: boolean }): void;
	attempt(key: string, outcome: { state: "connecting" } | { state: "failed"; code: string }): void;
	opened(connection: OpenedConnection): void;
	data(conn: number, bytes: Buffer): void;
	closed(conn: number): void;
}
