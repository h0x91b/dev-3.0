/**
 * The dialing end of a tunnel: a WebSocket client that refuses an oversized message by its header. Bun's own client
 * collects a message of any size, and inflates it, before anyone can say no.
 */
import { createHash, randomBytes } from "node:crypto";
import { connect as connectTcp, type Socket } from "node:net";
import { connect as connectTls } from "node:tls";
import { type Dial, MAX_PAYLOAD_BYTES, MAX_QUEUED_BYTES, type SocketEvents } from "./tunnel-socket";

const QUICK_TUNNELS = "trycloudflare.com";
const OPEN_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 16 * 1024;
const ACCEPT_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const [CONTINUATION, BINARY, CLOSE, PING, PONG] = [0, 2, 8, 9, 10];

/**
 * A new tunnel's name can take a while to reach the DNS, and whoever asks too early is told "no such name" for a minute.
 * Every quick tunnel is behind the same servers, so the name is given only to them: in TLS, and as the host.
 */
function open(url: URL): { socket: Socket; ready: string } {
	if (url.protocol === "ws:") return { socket: connectTcp(Number(url.port), url.hostname), ready: "connect" };
	const host = url.hostname.endsWith(`.${QUICK_TUNNELS}`) ? QUICK_TUNNELS : url.hostname;
	return { socket: connectTls({ host, port: 443, servername: url.hostname, ALPNProtocols: ["http/1.1"] }), ready: "secureConnect" };
}

export const dial: Dial = (address, opened, failed) => {
	const url = new URL(address);
	const key = randomBytes(16).toString("base64");
	const accept = createHash("sha1").update(key + ACCEPT_GUID).digest("base64");
	const { socket, ready } = open(url);
	let input: Buffer = Buffer.alloc(0);
	let upgraded = false;
	let events: SocketEvents | null = null;
	let over = false;
	const end = () => {
		if (over) return;
		over = true;
		clearTimeout(timer);
		socket.destroy();
		if (events) events.closed();
		else failed();
	};
	const timer = setTimeout(end, OPEN_TIMEOUT_MS);
	const write = (opcode: number, bytes: Uint8Array) => {
		if (over) return;
		socket.write(encode(opcode, bytes));
		if (socket.writableLength > MAX_QUEUED_BYTES) end();
	};
	const upgrade = () => {
		const at = input.indexOf("\r\n\r\n");
		if (at < 0) return input.byteLength > MAX_RESPONSE_BYTES && end();
		const [status, ...headers] = input.subarray(0, at).toString("latin1").split("\r\n");
		if (!/^HTTP\/1\.1 101 /.test(status) || !headers.some((line) => /^sec-websocket-accept:/i.test(line) && line.slice(line.indexOf(":") + 1).trim() === accept)) return end();
		input = input.subarray(at + 4);
		upgraded = true;
		clearTimeout(timer);
		events = opened({ send: (bytes) => write(BINARY, bytes), queued: () => socket.writableLength, close: end });
		if (!events) end();
	};
	socket.once(ready, () => {
		socket.setNoDelay(true);
		socket.write(`GET ${url.pathname} HTTP/1.1\r\nHost: ${url.host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
	});
	socket.on("data", (chunk: Buffer) => {
		if (over) return;
		input = input.byteLength ? Buffer.concat([input, chunk]) : chunk;
		if (!upgraded) upgrade();
		while (upgraded && !over) {
			const frame = decode(input);
			if (frame === "invalid") return end();
			if (!frame) return;
			input = input.subarray(frame.size);
			if (frame.opcode === CLOSE) return end();
			if (frame.opcode === PING) write(PONG, frame.payload);
			// The mesh cuts its bytes into messages itself, so the parts of a message can go on one by one.
			if ((frame.opcode === BINARY || frame.opcode === CONTINUATION) && frame.payload.byteLength) events?.data(Buffer.from(frame.payload));
		}
	});
	socket.on("error", end);
	socket.on("end", end);
	socket.on("close", end);
};

/** Null while the frame is not complete; `invalid` as soon as its header says so. */
function decode(input: Buffer): { opcode: number; payload: Buffer; size: number } | "invalid" | null {
	if (input.byteLength < 2) return null;
	const opcode = input[0] & 0x0f;
	const short = input[1] & 0x7f;
	const head = short === 126 ? 4 : short === 127 ? 10 : 2;
	// Reserved bits mean an extension nobody asked for, and a server never masks.
	if (input[0] & 0x70 || input[1] & 0x80 || ![CONTINUATION, BINARY, CLOSE, PING, PONG].includes(opcode)) return "invalid";
	if (input.byteLength < head) return null;
	const length = short === 126 ? input.readUInt16BE(2) : short === 127 ? Number(input.readBigUInt64BE(2)) : short;
	if (length > MAX_PAYLOAD_BYTES || (opcode >= CLOSE && length > 125)) return "invalid";
	return input.byteLength < head + length ? null : { opcode, payload: input.subarray(head, head + length), size: head + length };
}

function encode(opcode: number, bytes: Uint8Array): Buffer {
	const length = bytes.byteLength;
	const head = Buffer.alloc(length < 126 ? 2 : length < 65_536 ? 4 : 10);
	head[0] = 0x80 | opcode;
	head[1] = 0x80 | (length < 126 ? length : length < 65_536 ? 126 : 127);
	if (head.byteLength === 4) head.writeUInt16BE(length, 2);
	if (head.byteLength === 10) head.writeBigUInt64BE(BigInt(length), 2);
	const mask = randomBytes(4);
	const masked = Buffer.from(bytes);
	for (let i = 0; i < length; i++) masked[i] ^= mask[i & 3];
	return Buffer.concat([head, mask, masked]);
}
