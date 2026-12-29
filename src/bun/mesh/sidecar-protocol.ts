/** What dev3 and its mesh sidecar say to each other over the sidecar's stdin and stdout. Runs in Bun and in Bare. */
import { encodeFrame } from "./framing";

/** Bytes one connection may have on the way in either direction before the sender has to wait. */
export const CONNECTION_WINDOW_BYTES = 256 * 1024;
export const PIPE_FRAME_LIMIT = 1024 * 1024;

export interface SidecarStart {
	/** 32 bytes, hex. */
	topic: string;
	/** 32 bytes, hex: the device key's seed. */
	seed: string;
	/**
	 * With a stable, open address: answer strangers' lookups and keep small records for them, in this process's memory.
	 * False: never, not even one.
	 */
	helpNetwork: boolean;
	/** Tests only: a private DHT on this machine instead of the public one; nothing leaves the loopback interface then. */
	bootstrap?: { host: string; port: number }[];
}

export type ToSidecar =
	| ({ t: "start" } & SidecarStart)
	| { t: "close"; conn: number }
	/** This connection proved it belongs to the group, so it is never closed to make room. */
	| { t: "member"; conn: number }
	/** dev3 is done with this many received bytes. */
	| { t: "consumed"; conn: number; bytes: number }
	/** Look for the group again now: after a loss, a wake, a while without a known device. */
	| { t: "refresh" }
	/** Encrypt a stream that dev3 carries itself, in a WebSocket through Cloudflare. It then becomes an ordinary `open`. */
	| { t: "raw-open"; raw: number; initiator: boolean }
	| { t: "raw-close"; raw: number }
	| { t: "raw-consumed"; raw: number; bytes: number }
	/** Keep a small signed record in the DHT. `seed` makes its key, `value` is hex. */
	| { t: "publish"; seed: string; value: string; seq: number }
	| { t: "lookup"; key: string }
	| { t: "stop" };

export type FromSidecar =
	| { t: "network"; online: boolean; randomized: boolean; helping: boolean }
	| { t: "peer"; key: string; state: "connecting" }
	| { t: "peer"; key: string; state: "failed"; code: string }
	| { t: "open"; conn: number; key: string; initiator: boolean; handshakeHash: string; raw: number | null }
	| { t: "closed"; conn: number }
	| { t: "raw-close"; raw: number }
	| { t: "record"; key: string; value: string }
	/** This many bytes dev3 sent have left the sidecar's queue. */
	| { t: "consumed"; conn: number; bytes: number };

const CONTROL = Buffer.from([0]);

export function encodeControl(message: ToSidecar | FromSidecar): Buffer {
	return encodeFrame(CONTROL, Buffer.from(JSON.stringify(message)));
}

export const encodeData = (conn: number, bytes: Uint8Array): Buffer => encodeBytes(1, conn, bytes);
/** The encrypted side of a `raw-open`. */
export const encodeRaw = (raw: number, bytes: Uint8Array): Buffer => encodeBytes(2, raw, bytes);

function encodeBytes(kind: 1 | 2, id: number, bytes: Uint8Array): Buffer {
	const head = Buffer.alloc(5);
	head[0] = kind;
	head.writeUInt32BE(id, 1);
	return encodeFrame(head, bytes);
}

export function decodePipeFrame<T extends ToSidecar | FromSidecar>(frame: Buffer): { control: T } | { conn: number; bytes: Buffer } | { raw: number; bytes: Buffer } {
	if (frame[0] === 0) return { control: JSON.parse(frame.subarray(1).toString()) as T };
	const id = frame.readUInt32BE(1);
	const bytes = frame.subarray(5);
	return frame[0] === 2 ? { raw: id, bytes } : { conn: id, bytes };
}
