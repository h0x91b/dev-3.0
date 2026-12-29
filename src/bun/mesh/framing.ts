/** Length-prefixed frames, for the pipe to the sidecar and for the connection to another device alike. */

const HEADER_BYTES = 4;

export function encodeFrame(...parts: Uint8Array[]): Buffer {
	const header = Buffer.alloc(HEADER_BYTES);
	header.writeUInt32BE(parts.reduce((sum, part) => sum + part.byteLength, 0), 0);
	return Buffer.concat([header, ...parts]);
}

export class FrameReader {
	private chunks: Buffer[] = [];
	private size = 0;

	/** `limit` is checked on the header, before a byte of the body is kept. */
	constructor(public limit: number) {}

	push(chunk: Uint8Array): void {
		if (chunk.byteLength === 0) return;
		this.chunks.push(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
		this.size += chunk.byteLength;
	}

	/** The next whole frame, or null until more arrives. Throws on a frame over the limit. */
	next(): Buffer | null {
		if (this.size < HEADER_BYTES) return null;
		if (this.chunks[0].byteLength < HEADER_BYTES) this.join();
		const length = this.chunks[0].readUInt32BE(0);
		if (length > this.limit) throw new Error(`Frame of ${length} bytes is over the limit of ${this.limit}`);
		if (this.size < HEADER_BYTES + length) return null;
		if (this.chunks[0].byteLength < HEADER_BYTES + length) this.join();
		const head = this.chunks[0];
		const rest = head.subarray(HEADER_BYTES + length);
		if (rest.byteLength > 0) this.chunks[0] = rest;
		else this.chunks.shift();
		this.size -= HEADER_BYTES + length;
		return head.subarray(HEADER_BYTES, HEADER_BYTES + length);
	}

	private join(): void {
		this.chunks = [Buffer.concat(this.chunks)];
	}
}
