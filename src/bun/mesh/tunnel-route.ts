/**
 * The way through Cloudflare, for two devices no direct connection can be made between. One of them opens a tunnel to
 * itself and leaves its address for the group in the DHT; the other finds it there and dials. The bytes are encrypted
 * end to end in the sidecar, so Cloudflare sees who talks to whom, when and how much, and nothing else.
 */
import type { MeshTunnelView } from "../../shared/mesh";
import type { MeshTransport } from "./transport";
import { TunnelRecords } from "./tunnel-record";
import type { Dial, Listen, SocketEvents, TunnelListener, TunnelSocket } from "./tunnel-socket";

/** The device with the lower id opens first; the other one only when that brought nothing. */
const SECOND_WAITS_MS = 10_000;
/** Cloudflare gives one address only so many new tunnels in a while, so one is not thrown away at once. */
const KEEP_UNUSED_MS = 15 * 60_000;
const OPEN_AGAIN_MS = [60_000, 5 * 60_000, 15 * 60_000, 30 * 60_000];
/** The DHT forgets a record as its nodes come and go. */
const PUBLISH_AGAIN_MS = 10 * 60_000;
const LOOK_AFTER_MS = [5_000, 10_000, 30_000, 60_000, 120_000, 300_000];
/** A device that is there and cannot be reached is probably opening its tunnel now. */
const LOOK_OFTEN_MS = 5_000;
const LOOK_OFTEN_FOR_MS = 3 * 60_000;
/** Connections in the tunnel that have not proved they belong to the group. */
const MAX_UNPROVEN = 16;
/** More than both handshakes may take. */
const PROVE_WITHIN_MS = 30_000;
/** Above this the sidecar waits before it sends more. */
const QUEUE_BYTES = 64 * 1024;
const QUEUE_POLL_MS = 20;
/** `tick` comes on a timer of its own; without this every second one would be a moment too early. */
const TICK_SLACK_MS = 500;

/** What opens a public address for a local port. `cloudflare-opener.ts` in the app. */
export interface TunnelOpener {
	/** Why this computer cannot open one, or null. */
	problem(): MeshTunnelView["problem"];
	open(port: number): void;
	/** `wss://…` without a path, once it is reachable. Can change: a restarted tunnel gets a new name. */
	url(): string | null;
	/** Gave up; `open` has to be called again. */
	failed(): boolean;
	close(): void;
	/** Whether another device may send this one to that address. */
	accepts(url: string): boolean;
}

export interface TunnelParts {
	opener: TunnelOpener;
	listen: Listen;
	dial: Dial;
}

export interface MissingDevices {
	/** Whether the DHT can be used now. */
	online: boolean;
	/** Alive, but no direct path leads there. */
	unreachable: string[];
	/** Not connected, for whatever reason. Includes the unreachable ones. */
	missing: string[];
}

interface Raw {
	socket: TunnelSocket;
	accepted: boolean;
	proven: boolean;
	since: number;
}

export class TunnelRoute {
	private readonly records: TunnelRecords;
	private readonly raws = new Map<number, Raw>();
	private readonly dialing = new Set<string>();
	/** Record key → device, for the answers of the DHT. */
	private readonly asked = new Map<string, string>();
	private lastRaw = 0;
	private listener: TunnelListener | null = null;
	private openedAt = 0;
	private refusals = 0;
	private wantedSince = 0;
	private neededAt = 0;
	private published: string | null = null;
	private publishedAt = 0;
	private lastSeq = 0;
	private lookups = 0;
	private lookAt = 0;
	private missing: string[] = [];
	private stopped = false;

	constructor(private readonly own: { deviceId: string; groupSecret: Uint8Array; transport: MeshTransport; allowed: boolean } & TunnelParts) {
		this.records = new TunnelRecords(own.groupSecret);
	}

	view(): MeshTunnelView {
		const { allowed, opener } = this.own;
		return { allowed, state: !this.listener ? "closed" : this.published ? "open" : "opening", problem: opener.problem() ?? (this.listener && opener.failed() ? "refused" : null) };
	}

	allow(allowed: boolean): void {
		this.own.allowed = allowed;
		if (!allowed) this.shut();
	}

	/** Look again soon: something was lost, or the network changed. */
	hurry(): void {
		this.lookups = 0;
		this.lookAt = Date.now() + LOOK_AFTER_MS[0];
	}

	/** Also called without a network: a tunnel nobody needs has to close then too. */
	tick({ online, unreachable, missing }: MissingDevices): void {
		const now = Date.now();
		for (const [raw, { proven, since }] of [...this.raws]) if (!proven && now - since > PROVE_WITHIN_MS) this.end(raw);
		this.missing = missing;
		if (!unreachable.length) this.wantedSince = 0;
		else this.wantedSince ||= now;
		this.keepTunnel(unreachable, online, now);
		if (!online || !missing.length || now < this.lookAt) return;
		const often = this.wantedSince > 0 && now - this.wantedSince < LOOK_OFTEN_FOR_MS;
		this.lookAt = now + (often ? LOOK_OFTEN_MS : LOOK_AFTER_MS[Math.min(++this.lookups, LOOK_AFTER_MS.length - 1)]) - TICK_SLACK_MS;
		this.asked.clear();
		for (const id of missing) {
			const key = this.records.key(id);
			this.asked.set(key, id);
			this.own.transport.lookup(key);
		}
	}

	/** The DHT answered a lookup. */
	record(key: string, value: Buffer): void {
		const id = this.asked.get(key);
		if (!id || this.stopped || !this.missing.includes(id) || this.dialing.has(id)) return;
		const url = this.records.open(id, value);
		if (!url || !this.own.opener.accepts(url)) return;
		this.dialing.add(id);
		const over = () => this.dialing.delete(id);
		try {
			this.own.dial(url, (socket) => this.attach(socket, false, over), over);
		} catch {
			// The address came from another device; a bad one must not hurt anything but itself.
			over();
		}
	}

	/** Encrypted bytes from the sidecar, for the socket. */
	send(raw: number, bytes: Uint8Array): void {
		const { socket } = this.raws.get(raw) ?? {};
		if (!socket) return;
		socket.send(bytes);
		const confirm = () => {
			if (!this.raws.has(raw)) return;
			if (socket.queued() > QUEUE_BYTES) setTimeout(confirm, QUEUE_POLL_MS);
			else this.own.transport.rawConsumed(raw, bytes.byteLength);
		};
		confirm();
	}

	proven(raw: number): void {
		const entry = this.raws.get(raw);
		if (entry) entry.proven = true;
	}

	/** The sidecar is done with it. */
	closed(raw: number): void {
		const entry = this.raws.get(raw);
		this.raws.delete(raw);
		entry?.socket.close();
	}

	/** Before the transport stops: takes the address back while there is still a network to say so. */
	stop(): void {
		this.stopped = true;
		this.shut();
		for (const raw of [...this.raws.keys()]) this.closed(raw);
	}

	private keepTunnel(unreachable: string[], online: boolean, now: number): void {
		const { allowed, opener, deviceId } = this.own;
		if (!allowed) return;
		if (opener.problem()) return this.shut();
		const inUse = [...this.raws.values()].some(({ accepted, proven }) => accepted && proven);
		if (unreachable.length || inUse) this.neededAt = now;
		if (!this.listener) {
			const first = unreachable.every((id) => deviceId < id);
			if (online && this.wantedSince && now - this.wantedSince >= (first ? 0 : SECOND_WAITS_MS - TICK_SLACK_MS)) this.openTunnel(now);
			return;
		}
		if (now - this.neededAt >= KEEP_UNUSED_MS) return this.shut();
		if (!online) {
			// The network may come back with another sidecar, which never heard of the record.
			this.publishedAt = 0;
			return;
		}
		if (opener.failed() && now - this.openedAt >= OPEN_AGAIN_MS[Math.min(this.refusals, OPEN_AGAIN_MS.length - 1)]) {
			this.refusals += 1;
			this.openedAt = now;
			opener.open(this.listener.port);
		}
		const url = opener.url();
		if (url) this.refusals = 0;
		const address = url && url + this.listener.path;
		if (address === this.published && (!address || now - this.publishedAt < PUBLISH_AGAIN_MS)) return;
		this.publish(address);
	}

	private openTunnel(now: number): void {
		this.listener = this.own.listen((socket) => {
			const unproven = [...this.raws.values()].filter(({ accepted, proven }) => accepted && !proven).length;
			return unproven >= MAX_UNPROVEN ? null : this.attach(socket, true, () => {});
		});
		this.openedAt = now;
		this.own.opener.open(this.listener.port);
	}

	private shut(): void {
		if (!this.listener) return;
		if (this.published) this.publish(null);
		this.own.opener.close();
		this.listener.stop();
		this.listener = null;
		for (const [raw, { accepted }] of [...this.raws]) if (accepted) this.end(raw);
	}

	private publish(address: string | null): void {
		const { deviceId, transport } = this.own;
		this.published = address;
		this.publishedAt = Date.now();
		// The DHT keeps what it has unless the number grows.
		this.lastSeq = Math.max(this.lastSeq + 1, Date.now());
		transport.publish(this.records.seed(deviceId).toString("hex"), this.records.seal(deviceId, address), this.lastSeq);
	}

	private attach(socket: TunnelSocket, accepted: boolean, over: () => void): SocketEvents | null {
		if (this.stopped) {
			over();
			return null;
		}
		const raw = ++this.lastRaw;
		this.raws.set(raw, { socket, accepted, proven: false, since: Date.now() });
		this.own.transport.rawOpen(raw, !accepted);
		return {
			data: (bytes) => this.own.transport.rawReceived(raw, bytes),
			closed: () => {
				over();
				if (this.raws.has(raw)) this.end(raw);
			},
		};
	}

	private end(raw: number): void {
		this.own.transport.rawClose(raw);
		this.closed(raw);
	}
}
