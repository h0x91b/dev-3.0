/**
 * The way through a third machine of the group: it takes encrypted bytes from one connection and puts them on another.
 * It learns who talks to whom and how much, and cannot read or change a byte: Noise runs between the two ends.
 */
import { randomBytes } from "node:crypto";
import type { MeshForwardView } from "../../shared/mesh";
import type { RawStreams } from "./raw-streams";
import type { SocketEvents } from "./tunnel-socket";

/** The first byte of a frame of this kind. A message is JSON and starts with `{`. */
export const FORWARD_MARK = 1;
/** `ASK`: the end asks the middle for a device. `OPEN`: the middle tells that device who asks. */
const [ASK, OPEN, DATA, CREDIT, CLOSE] = [1, 2, 3, 4, 5];
const CHANNEL_BYTES = 16;
const HEAD_BYTES = 2 + CHANNEL_BYTES;
const CHUNK_BYTES = 32 * 1024;
/** Sent and not yet taken by the other end. Bounds what waits in the middle. */
const WINDOW_BYTES = 64 * 1024;
/** Pairs this machine carries at once. */
const MAX_PAIRS = 16;
const MAX_PAIRS_OF_ONE = 4;
const ASK_AGAIN_MS = 15_000;
/** Far more than a machine that misses every other one needs. */
const MAX_ASKS_PER_TICK = 100;
/** The two ends ping each other through the pair every 15 seconds. */
const PAIR_IDLE_MS = 60_000;
/** Of a connection's queue, for what is not forwarded: pings, messages, and the control frames here. */
const SPARE_BYTES = 64 * 1024;
const QUEUE_POLL_MS = 20;
const MAX_CONTROL_WAITING = 256;

interface End {
	target: string;
	via: string;
	events: SocketEvents;
	queue: Uint8Array[];
	queued: number;
	onTheWay: number;
	timer: ReturnType<typeof setTimeout> | null;
}

/** From one end to the other. */
interface Direction {
	/** Taken from the sender and not yet confirmed by the other end. */
	open: number;
	queue: Buffer[];
	timer: ReturnType<typeof setTimeout> | null;
}

interface Pair {
	/** The end that asked. */
	a: string;
	b: string;
	usedAt: number;
	fromA: Direction;
	fromB: Direction;
}

export interface MemberRouteHost {
	deviceId: string;
	/** False when the device is not connected or its connection has only `spare` bytes left. */
	send(deviceId: string, frame: Uint8Array, spare: number): boolean;
	/** Connected without a third machine in between, so bytes can never run in a circle. */
	reaches(deviceId: string): boolean;
	/** Connected machines that offer to pass traffic on. */
	forwarders(): string[];
}

export class MemberRoute {
	private readonly ends = new Map<string, End>();
	private readonly pairs = new Map<string, Pair>();
	private readonly asked = new Map<string, { at: number; turn: number }>();
	/** Control frames that found a full queue: losing one would leave the two ends with different ideas. */
	private readonly waiting = new Map<string, Buffer[]>();
	private readonly asks = new Map<string, number>();
	private bytes = 0;

	constructor(private readonly host: MemberRouteHost, private readonly raws: RawStreams, private allowed: boolean) {}

	view(): MeshForwardView {
		return { allowed: this.allowed, pairs: this.pairs.size, bytes: this.bytes };
	}

	allow(allowed: boolean): void {
		this.allowed = allowed;
		if (!allowed) for (const [channel, { a, b }] of [...this.pairs]) this.closePair(channel, [a, b]);
	}

	tick(missing: string[]): void {
		const now = Date.now();
		this.asks.clear();
		for (const id of [...this.waiting.keys()]) {
			if (this.host.reaches(id)) this.flush(id);
			else this.waiting.delete(id);
		}
		for (const [channel, pair] of [...this.pairs]) if (now - pair.usedAt > PAIR_IDLE_MS) this.closePair(channel, [pair.a, pair.b]);
		for (const id of this.asked.keys()) if (!missing.includes(id)) this.asked.delete(id);
		const forwarders = this.host.forwarders();
		for (const target of missing) {
			const { at, turn } = this.asked.get(target) ?? { at: 0, turn: 0 };
			const through = forwarders.filter((id) => id !== target);
			if (!through.length || now - at < ASK_AGAIN_MS || [...this.ends.values()].some((end) => end.target === target)) continue;
			this.asked.set(target, { at: now, turn: turn + 1 });
			this.ask(target, through[turn % through.length]);
		}
	}

	receive(from: string, frame: Buffer): void {
		if (frame.byteLength < HEAD_BYTES) return;
		this.flush(from);
		const kind = frame[1];
		const channel = frame.subarray(2, HEAD_BYTES).toString("hex");
		const body = frame.subarray(HEAD_BYTES);
		const pair = this.pairs.get(channel);
		if (pair) return this.passOn(pair, channel, from, kind, frame, body);
		if (kind === ASK) return this.connect(channel, from, body.toString("hex"));
		if (kind === OPEN) return this.accept(channel, from, body.toString("hex"));
		const end = this.ends.get(channel);
		if (!end || end.via !== from) return;
		if (kind === CLOSE) return this.drop(channel);
		if (kind === CREDIT && body.byteLength === 4) {
			end.onTheWay = Math.max(0, end.onTheWay - body.readUInt32BE(0));
			return this.pump(channel, end);
		}
		if (kind !== DATA) return;
		end.events.data(Buffer.from(body));
		const taken = Buffer.alloc(4);
		taken.writeUInt32BE(body.byteLength);
		this.tell(from, encode(CREDIT, channel, taken));
	}

	/** A device is no longer connected: what ran through it, or to it, is over. */
	gone(deviceId: string): void {
		this.waiting.delete(deviceId);
		for (const [channel, { a, b }] of [...this.pairs]) if (a === deviceId || b === deviceId) this.closePair(channel, [a === deviceId ? b : a]);
		for (const [channel, { via }] of [...this.ends]) if (via === deviceId) this.drop(channel);
	}

	private ask(target: string, via: string): void {
		const channel = randomBytes(CHANNEL_BYTES).toString("hex");
		if (this.open(channel, target, via, false)) this.tell(via, encode(ASK, channel, Buffer.from(target, "hex")));
	}

	private accept(channel: string, via: string, source: string): void {
		if (this.ends.has(channel) || !isDeviceId(source) || source === this.host.deviceId || !this.open(channel, source, via, true)) this.tell(via, encode(CLOSE, channel));
	}

	private open(channel: string, target: string, via: string, accepted: boolean): boolean {
		const socket = {
			send: (bytes: Uint8Array) => {
				const end = this.ends.get(channel);
				if (!end) return;
				for (let at = 0; at < bytes.byteLength; at += CHUNK_BYTES) end.queue.push(bytes.slice(at, at + CHUNK_BYTES));
				end.queued += bytes.byteLength;
				this.pump(channel, end);
			},
			queued: () => {
				const end = this.ends.get(channel);
				return end ? end.queued + end.onTheWay : 0;
			},
			close: () => {
				if (this.ends.delete(channel)) this.tell(via, encode(CLOSE, channel));
			},
		};
		// The sidecar answers later, never from inside `attach`, so the entry is there in time.
		const events = this.raws.attach(socket, { route: "member", via }, accepted);
		if (events) this.ends.set(channel, { target, via, events, queue: [], queued: 0, onTheWay: 0, timer: null });
		return events !== null;
	}

	private pump(channel: string, end: End): void {
		while (end.queue.length && end.onTheWay < WINDOW_BYTES) {
			const [bytes] = end.queue;
			if (!this.host.send(end.via, encode(DATA, channel, bytes), SPARE_BYTES)) {
				end.timer ??= setTimeout(() => {
					end.timer = null;
					if (this.ends.get(channel) === end) this.pump(channel, end);
				}, QUEUE_POLL_MS);
				return;
			}
			end.queue.shift();
			end.queued -= bytes.byteLength;
			end.onTheWay += bytes.byteLength;
		}
	}

	private drop(channel: string): void {
		const end = this.ends.get(channel);
		this.ends.delete(channel);
		end?.events.closed();
	}

	private connect(channel: string, from: string, target: string): void {
		const { host } = this;
		const asks = (this.asks.get(from) ?? 0) + 1;
		this.asks.set(from, asks);
		if (asks > MAX_ASKS_PER_TICK) return;
		const mine = [...this.pairs.values()].filter(({ a }) => a === from).length;
		const possible = this.allowed && isDeviceId(target) && target !== from && target !== host.deviceId && host.reaches(from) && host.reaches(target);
		if (!possible || this.ends.has(channel) || this.pairs.size >= MAX_PAIRS || mine >= MAX_PAIRS_OF_ONE) return this.tell(from, encode(CLOSE, channel));
		const direction = (): Direction => ({ open: 0, queue: [], timer: null });
		this.pairs.set(channel, { a: from, b: target, usedAt: Date.now(), fromA: direction(), fromB: direction() });
		this.tell(target, encode(OPEN, channel, Buffer.from(from, "hex")));
	}

	private passOn(pair: Pair, channel: string, from: string, kind: number, frame: Buffer, body: Buffer): void {
		const { a, b, fromA, fromB } = pair;
		if (from !== a && from !== b) return;
		const to = from === a ? b : a;
		if (kind === CLOSE) return this.closePair(channel, [to]);
		pair.usedAt = Date.now();
		const [there, back] = from === a ? [fromA, fromB] : [fromB, fromA];
		if (kind === CREDIT && body.byteLength === 4) {
			back.open = Math.max(0, back.open - body.readUInt32BE(0));
			return this.tell(to, Buffer.from(frame));
		}
		if (kind !== DATA || !body.byteLength) return;
		there.open += body.byteLength;
		// An end of ours never sends more than this before the other one confirmed it.
		if (there.open > WINDOW_BYTES + CHUNK_BYTES) return this.closePair(channel, [a, b]);
		this.bytes += body.byteLength;
		there.queue.push(Buffer.from(frame));
		this.move(channel, pair, there, to);
	}

	private move(channel: string, pair: Pair, direction: Direction, to: string): void {
		while (direction.queue.length && this.host.send(to, direction.queue[0], SPARE_BYTES)) direction.queue.shift();
		if (!direction.queue.length) return;
		direction.timer ??= setTimeout(() => {
			direction.timer = null;
			if (this.pairs.get(channel) === pair) this.move(channel, pair, direction, to);
		}, QUEUE_POLL_MS);
	}

	/** A control frame: never lost while the connection lives, and in order. */
	private tell(to: string, frame: Buffer): void {
		this.flush(to);
		const waiting = this.waiting.get(to) ?? [];
		if (!waiting.length && this.host.send(to, frame, 0)) return;
		if (waiting.length < MAX_CONTROL_WAITING) this.waiting.set(to, [...waiting, frame]);
	}

	private flush(to: string): void {
		const waiting = this.waiting.get(to);
		if (!waiting) return;
		while (waiting.length && this.host.send(to, waiting[0], 0)) waiting.shift();
		if (!waiting.length) this.waiting.delete(to);
	}

	private closePair(channel: string, tell: string[]): void {
		this.pairs.delete(channel);
		for (const id of tell) this.tell(id, encode(CLOSE, channel));
	}
}

function encode(kind: number, channel: string, body: Uint8Array = new Uint8Array(0)): Buffer {
	return Buffer.concat([Buffer.from([FORWARD_MARK, kind]), Buffer.from(channel, "hex"), body]);
}

const isDeviceId = (id: string): boolean => /^[0-9a-f]{64}$/.test(id);
