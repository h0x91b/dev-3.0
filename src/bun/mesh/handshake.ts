/**
 * Proves that both ends of an encrypted connection know the group secret, without sending it.
 *
 * Noise already proves which device key is at each end. The proof here is an HMAC over everything that makes this one
 * connection unique: the two roles, both device keys, a fresh nonce from each side and Noise's handshake hash. So it is
 * worthless on another connection, from the other role, or later. The side that dialed proves itself first: a stranger
 * who learned the topic from the DHT and connects gets nothing computed from the secret.
 */
import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";

const SECRET_BYTES = 32;
const NONCE_BYTES = 32;
const AUTH_VERSION = 1;

export const derive = (secret: Uint8Array, context: string) => Buffer.from(hkdfSync("sha256", exact(secret, SECRET_BYTES), new Uint8Array(0), context, 32));

export const discoveryTopic = (secret: Uint8Array): Buffer => derive(secret, "dev3-discovery-v1");
export const authKey = (secret: Uint8Array): Buffer => derive(secret, "dev3-auth-v1");

export interface HandshakeInput {
	authKey: Uint8Array;
	initiator: boolean;
	localKey: Uint8Array;
	remoteKey: Uint8Array;
	/** Noise's hash of the whole key exchange: different on every connection, equal at both of its ends. */
	handshakeHash: Uint8Array;
}

type Step = { send?: Buffer; done?: true };
type Role = "initiator" | "responder";

/** One side of one handshake. Any message out of order, malformed or wrong throws, and the connection must be closed. */
export class Handshake {
	private readonly nonce = randomBytes(NONCE_BYTES);
	private remoteNonce: Buffer | null = null;
	private finished = false;

	constructor(private readonly input: HandshakeInput) {
		exact(input.authKey, 32);
		exact(input.localKey, 32);
		exact(input.remoteKey, 32);
		exact(input.handshakeHash, 64);
		if (Buffer.from(input.localKey).equals(input.remoteKey)) throw new Error("Connected to this very device");
	}

	/** What the dialing side sends first; the other side waits. */
	first(): Buffer | null {
		return this.input.initiator ? this.hello() : null;
	}

	receive(frame: Uint8Array): Step {
		if (this.finished) throw new Error("Handshake is over");
		if (!this.remoteNonce) {
			this.remoteNonce = this.readHello(frame);
			return { send: this.input.initiator ? this.proof("initiator") : this.hello() };
		}
		const theirs: Role = this.input.initiator ? "responder" : "initiator";
		if (frame.byteLength !== 32 || !timingSafeEqual(frame, this.proof(theirs))) throw new Error("Not a member of this group");
		this.finished = true;
		return this.input.initiator ? { done: true } : { send: this.proof("responder"), done: true };
	}

	private hello(): Buffer {
		return Buffer.concat([Buffer.from([AUTH_VERSION]), this.nonce]);
	}

	private readHello(frame: Uint8Array): Buffer {
		if (frame.byteLength !== 1 + NONCE_BYTES || frame[0] !== AUTH_VERSION) throw new Error("Unknown handshake");
		return Buffer.from(frame.subarray(1));
	}

	/** Every field has a fixed length, so the bytes read only one way. */
	private proof(role: Role): Buffer {
		const { initiator, localKey, remoteKey, handshakeHash } = this.input;
		const remoteNonce = this.remoteNonce as Buffer;
		const mac = createHmac("sha256", this.input.authKey);
		mac.update(`dev3-mesh-auth-v${AUTH_VERSION}:${role}:`);
		for (const [ours, theirs] of [[localKey, remoteKey], [this.nonce, remoteNonce]]) {
			mac.update(initiator ? ours : theirs);
			mac.update(initiator ? theirs : ours);
		}
		mac.update(handshakeHash);
		return mac.digest();
	}
}

function exact(bytes: Uint8Array, length: number): Uint8Array {
	if (bytes.byteLength !== length) throw new Error(`Expected ${length} bytes, got ${bytes.byteLength}`);
	return bytes;
}
