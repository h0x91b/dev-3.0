/**
 * The way through Cloudflare, for two devices no direct connection can be made between. One of them opens a tunnel to
 * itself and leaves its address for the group in the DHT; the other finds it there and dials. The bytes are encrypted
 * end to end in the sidecar, so Cloudflare sees who talks to whom, when and how much, and nothing else.
 */
import type { MeshTunnelView } from "../../shared/mesh";
import type { RawStreams } from "./raw-streams";
import type { MeshTransport } from "./transport";
import { TunnelRecords } from "./tunnel-record";
import type { Dial, Listen, TunnelListener } from "./tunnel-socket";

/** The device with the lower id opens first; the other one only when that brought nothing. */
const SECOND_WAITS_MS = 10_000;
/** Cloudflare gives one address only so many new tunnels in a while, and a refused one more often makes it worse. */
const ASK_AGAIN_MS = [5 * 60_000, 15 * 60_000, 30 * 60_000, 60 * 60_000];
/** After such a time a lost tunnel says nothing about the next one. */
const STEADY_MS = 10 * 60_000;
/** Also when the person switches it off and on again. */
const ASK_APART_MS = 60_000;
/** The DHT forgets a record as its nodes come and go. */
const PUBLISH_AGAIN_MS = 10 * 60_000;
const LOOK_AFTER_MS = [5_000, 10_000, 30_000, 60_000, 120_000, 300_000];
/** A device that is there and cannot be reached is probably opening its tunnel now. */
const LOOK_OFTEN_MS = 5_000;
const LOOK_OFTEN_FOR_MS = 3 * 60_000;
/** `tick` comes on a timer of its own; without this every second one would be a moment too early. */
const TICK_SLACK_MS = 500;
const WAY = { route: "cloudflare", via: null } as const;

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

export class TunnelRoute {
	private readonly records: TunnelRecords;
	private readonly dialing = new Set<string>();
	/** Record key → device, for the answers of the DHT. */
	private readonly lookedUp = new Map<string, string>();
	private listener: TunnelListener | null = null;
	/** Cloudflare was asked, and what came of it is not over. */
	private asked = false;
	private askedAt = 0;
	private askAt = 0;
	private servedSince = 0;
	private setbacks = 0;
	private wantedSince = 0;
	private published: string | null = null;
	private publishedAt = 0;
	private lastSeq = 0;
	private lookups = 0;
	private lookAt = 0;
	private missing: string[] = [];
	private stopped = false;

	constructor(private readonly own: { deviceId: string; groupSecret: Uint8Array; transport: MeshTransport; raws: RawStreams; allowed: boolean } & TunnelParts) {
		this.records = new TunnelRecords(own.groupSecret);
	}

	view(): MeshTunnelView {
		const { allowed, opener } = this.own;
		const waits = this.listener !== null && !this.asked && this.setbacks > 0;
		return {
			allowed,
			state: !this.listener ? "closed" : this.published ? "open" : "opening",
			problem: opener.problem() ?? (waits ? "refused" : null),
			retryInMinutes: waits ? Math.max(1, Math.ceil((this.askAt - Date.now()) / 60_000)) : null,
		};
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

	tick({ online, unreachable, missing }: MissingDevices): void {
		const now = Date.now();
		this.missing = missing;
		if (!unreachable.length) this.wantedSince = 0;
		else this.wantedSince ||= now;
		this.keepTunnel(unreachable, online, now);
		if (!online || !missing.length || now < this.lookAt) return;
		const often = this.wantedSince > 0 && now - this.wantedSince < LOOK_OFTEN_FOR_MS;
		this.lookAt = now + (often ? LOOK_OFTEN_MS : LOOK_AFTER_MS[Math.min(++this.lookups, LOOK_AFTER_MS.length - 1)]) - TICK_SLACK_MS;
		this.lookedUp.clear();
		for (const id of missing) {
			const key = this.records.key(id);
			this.lookedUp.set(key, id);
			this.own.transport.lookup(key);
		}
	}

	/** The DHT answered a lookup. */
	record(key: string, value: Buffer): void {
		const id = this.lookedUp.get(key);
		if (!id || this.stopped || !this.missing.includes(id) || this.dialing.has(id)) return;
		const url = this.records.open(id, value);
		if (!url || !this.own.opener.accepts(url)) return;
		this.dialing.add(id);
		const over = () => this.dialing.delete(id);
		try {
			this.own.dial(url, (socket) => this.own.raws.attach(socket, WAY, false, over), over);
		} catch {
			// The address came from another device; a bad one must not hurt anything but itself.
			over();
		}
	}

	/** Before the transport stops: takes the address back while there is still a network to say so. */
	stop(): void {
		this.stopped = true;
		this.shut();
	}

	private keepTunnel(unreachable: string[], online: boolean, now: number): void {
		const { allowed, opener, deviceId } = this.own;
		if (!allowed) return;
		if (opener.problem()) return this.shut();
		if (!this.listener) {
			const first = unreachable.every((id) => deviceId < id);
			if (!online || !this.wantedSince || now - this.wantedSince < (first ? 0 : SECOND_WAITS_MS - TICK_SLACK_MS)) return;
			// From here on it stays for every machine of the group, until dev3 quits or the person switches it off.
			this.listener = this.own.listen((socket) => this.own.raws.attach(socket, WAY, true));
		}
		if (!online) {
			// The network may come back with another sidecar, which never heard of the record.
			this.publishedAt = 0;
			return;
		}
		if (this.asked && opener.failed()) this.setBack(now);
		if (!this.asked && now >= this.askAt) {
			this.asked = true;
			this.askedAt = now;
			opener.open(this.listener.port);
		}
		const url = opener.url();
		if (url) this.servedSince ||= now;
		const address = url && url + this.listener.path;
		if (address === this.published && (!address || now - this.publishedAt < PUBLISH_AGAIN_MS)) return;
		this.publish(address);
	}

	/** Refused, or lost. One that had served is replaced at once, but only the first time in a row. */
	private setBack(now: number): void {
		if (this.servedSince && now - this.servedSince >= STEADY_MS) this.setbacks = 0;
		const pause = this.servedSince && !this.setbacks ? 0 : ASK_AGAIN_MS[Math.min(this.setbacks, ASK_AGAIN_MS.length - 1)];
		this.setbacks += 1;
		this.askAt = now + pause;
		this.asked = false;
		this.servedSince = 0;
	}

	private shut(): void {
		if (!this.listener) return;
		if (this.published) this.publish(null);
		this.own.opener.close();
		if (this.asked) this.askAt = this.askedAt + ASK_APART_MS;
		this.asked = false;
		this.servedSince = 0;
		this.listener.stop();
		this.listener = null;
		this.own.raws.endAccepted("cloudflare");
	}

	private publish(address: string | null): void {
		const { deviceId, transport } = this.own;
		this.published = address;
		this.publishedAt = Date.now();
		// The DHT keeps what it has unless the number grows.
		this.lastSeq = Math.max(this.lastSeq + 1, Date.now());
		transport.publish(this.records.seed(deviceId).toString("hex"), this.records.seal(deviceId, address), this.lastSeq);
	}
}
