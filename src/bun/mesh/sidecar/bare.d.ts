/** The few names of untyped packages the sidecar uses. */
declare module "bare-pipe" {
	import type { Duplex } from "node:stream";
	const Pipe: new (fd: number) => Duplex;
	export default Pipe;
}

declare module "bare-fs" {
	const fs: { write(fd: number, bytes: Uint8Array, offset: number, length: number, done: (error: Error | null, written: number) => void): void };
	export default fs;
}

declare module "hyperdht" {
	import type { Duplex } from "node:stream";
	import type { EventEmitter } from "node:events";

	export interface NoiseConnection extends Duplex {
		isInitiator: boolean;
		remotePublicKey: Buffer;
		handshakeHash: Buffer;
		/** Decrypted bytes that arrived. */
		rawBytesRead: number;
		/** Internals, for the memory guard: the size of the message being put together, and what waits in the raw stream. */
		_len: number;
		rawStream: { _readableState: { buffered: number } } | null;
		sendKeepAlive(): void;
	}

	export default class HyperDHT extends EventEmitter {
		constructor(options: { ephemeral?: true; maxSize: number; host?: string; bootstrap?: { host: string; port: number }[] });
		online: boolean;
		/** The UDP socket connections leave from. */
		socket: unknown;
		toArray(options: { limit: number }): { host: string; port: number }[];
		/** `to` is this machine's address as that node sees it. */
		ping(node: { host: string; port: number }, options: { socket: unknown; retry: boolean }): Promise<{ to: { host: string; port: number } }>;
		/** False once this node keeps records for others. */
		ephemeral: boolean;
		connect(key: Buffer, options?: unknown): NoiseConnection;
	}
}

declare module "hyperswarm" {
	import type { EventEmitter } from "node:events";
	import type HyperDHT from "hyperdht";
	import type { NoiseConnection } from "hyperdht";

	export default class Hyperswarm extends EventEmitter {
		constructor(options: { dht: HyperDHT; seed: Buffer; maxPeers: number });
		dht: HyperDHT;
		server: EventEmitter;
		connections: Set<NoiseConnection>;
		join(topic: Buffer): { refresh(): Promise<unknown> };
		destroy(): Promise<void>;
	}
}

declare const Bare: { platform: string; exit(code?: number): never };
