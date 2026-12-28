/** Streams the sidecar encrypts and dev3 carries itself: through a Cloudflare tunnel or another member. */
import type { MeshTransport } from "./transport";
import type { SocketEvents, TunnelSocket } from "./tunnel-socket";

/** Streams of one route that somebody else opened and that have not proved they belong to the group. */
const MAX_UNPROVEN = 16;
/** More than both handshakes may take. */
const PROVE_WITHIN_MS = 30_000;
/** Above this the sidecar waits before it sends more. */
const QUEUE_BYTES = 64 * 1024;
const QUEUE_POLL_MS = 20;

export type RawWay = { route: "cloudflare"; via: null } | { route: "member"; via: string };

interface Raw {
	socket: TunnelSocket;
	way: RawWay;
	accepted: boolean;
	proven: boolean;
	since: number;
}

export class RawStreams {
	private readonly raws = new Map<number, Raw>();
	private last = 0;
	private stopped = false;

	constructor(private readonly transport: MeshTransport) {}

	/** Null when there is no room, or the mesh is going down. */
	attach(socket: TunnelSocket, way: RawWay, accepted: boolean, over: () => void = () => {}): SocketEvents | null {
		if (this.stopped || (accepted && [...this.raws.values()].filter((raw) => raw.accepted && !raw.proven && raw.way.route === way.route).length >= MAX_UNPROVEN)) {
			over();
			return null;
		}
		const raw = ++this.last;
		this.raws.set(raw, { socket, way, accepted, proven: false, since: Date.now() });
		this.transport.rawOpen(raw, !accepted);
		return {
			data: (bytes) => this.transport.rawReceived(raw, bytes),
			closed: () => {
				over();
				if (this.raws.has(raw)) this.end(raw);
			},
		};
	}

	/** Encrypted bytes from the sidecar, for the socket. */
	send(raw: number, bytes: Uint8Array): void {
		const { socket } = this.raws.get(raw) ?? {};
		if (!socket) return;
		socket.send(bytes);
		const confirm = () => {
			if (!this.raws.has(raw)) return;
			if (socket.queued() > QUEUE_BYTES) setTimeout(confirm, QUEUE_POLL_MS);
			else this.transport.rawConsumed(raw, bytes.byteLength);
		};
		confirm();
	}

	proven(raw: number): void {
		const entry = this.raws.get(raw);
		if (entry) entry.proven = true;
	}

	way(raw: number): RawWay | null {
		return this.raws.get(raw)?.way ?? null;
	}

	/** Whether another machine uses the tunnel this one opened. */
	tunnelInUse(): boolean {
		return [...this.raws.values()].some(({ way, accepted, proven }) => way.route === "cloudflare" && accepted && proven);
	}

	endAccepted(route: RawWay["route"]): void {
		for (const [raw, entry] of [...this.raws]) if (entry.accepted && entry.way.route === route) this.end(raw);
	}

	/** The sidecar is done with it. */
	closed(raw: number): void {
		const entry = this.raws.get(raw);
		this.raws.delete(raw);
		entry?.socket.close();
	}

	tick(): void {
		for (const [raw, { proven, since }] of [...this.raws]) if (!proven && Date.now() - since > PROVE_WITHIN_MS) this.end(raw);
	}

	stop(): void {
		this.stopped = true;
		for (const raw of [...this.raws.keys()]) this.closed(raw);
	}

	private end(raw: number): void {
		this.transport.rawClose(raw);
		this.closed(raw);
	}
}
