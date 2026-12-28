/**
 * The mesh of one group, seen from this device: finds the others, lets in only those that prove they know the group
 * secret, keeps the list of known devices, and passes messages. Every device is equal; there is no server.
 */
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import type { MeshDeviceView, MeshForwardView, MeshLinkState, MeshNetworkView, MeshTunnelView } from "../../shared/mesh";
import { type Answer, DeviceSession, errorCode, type LocalInfo, MeshRequestError } from "./device-session";
import { encodeFrame, FrameReader } from "./framing";
import { authKey, discoveryTopic, Handshake } from "./handshake";
import { type DeviceInfo, isRecord, type MeshMessage, MESSAGE_FRAME_LIMIT } from "./messages";
import type { MeshTransport, OpenedConnection } from "./transport";
import { MemberRoute } from "./member-route";
import { RawStreams, type RawWay } from "./raw-streams";
import { type TunnelParts, TunnelRoute } from "./tunnel-route";

const HANDSHAKE_FRAME_LIMIT = 64;
const HANDSHAKE_TIMEOUT_MS = 10_000;
const TICK_MS = 5_000;
/** A tick this late means the machine slept. */
const SLEPT_MS = 20_000;
const PING_EVERY_MS = 15_000;
const PING_TIMEOUT_MS = 10_000;
const MAX_STUCK = 3;
/** Hyperswarm alone stops trying after four failures and looks again only 10 to 12 minutes later. */
const SEARCH_AGAIN_MS = [2_000, 10_000, 30_000, 60_000, 120_000, 300_000];
const MAX_STRANGERS = 16;
/** A secret holder can make up any number of devices; beyond this the one not seen for longest goes. */
const MAX_KNOWN = 64;
const SEEN_IDS_KEPT = 1_000;
const SEND_TIMEOUT_MS = 10_000;
const RESEND_AFTER_MS = 4_000;
/** After a better way was found, the old one stays this long for the answers that are still due on it. */
const RETIRE_MS = 15_000;
/** Every search gives a new verdict; without one for this long the old one says nothing. */
const VERDICT_MS = 15 * 60_000;

/**
 * Hyperswarm's words for "it is there, but no direct path leads to it". PEER_CONNECTION_FAILED is not one: it also
 * comes for the record of a device that is long gone.
 */
const NO_DIRECT_PATH = /HOLEPUNCH/;

/** `unknown`: it left this device, but the other side did not confirm it. */
export type SendOutcome = "delivered" | "unknown" | "not-sent";

export interface KnownDevice {
	id: string;
	info: DeviceInfo;
	firstConnectedAt: number;
	lastConnectedAt: number;
}

export interface DeviceMeshOptions {
	groupSecret: Uint8Array;
	/** 32 bytes; the device's identity comes from it. */
	deviceSeed: Uint8Array;
	/** The public key of `deviceSeed`. */
	deviceKey: Uint8Array;
	info: LocalInfo;
	known: KnownDevice[];
	helpNetwork: boolean;
	transport: MeshTransport;
	tunnel: TunnelParts & { allowed: boolean };
	/** Whether this device passes traffic on between two others. */
	forward: boolean;
	bootstrap?: { host: string; port: number }[];
}

interface MeshEvents {
	/** The devices, their state or the network changed. */
	change: [];
	/** The list worth keeping on disk changed. */
	known: [KnownDevice[]];
	message: [deviceId: string, payload: unknown];
}

type RequestHandler = (deviceId: string, params: unknown) => Promise<unknown>;

interface Link {
	conn: number;
	deviceId: string;
	initiator: boolean;
	raw: number | null;
	/** Null for a direct one. */
	way: RawWay | null;
	frames: FrameReader;
	handshake: Handshake | null;
	session: DeviceSession;
	/** Runs until the other side has said hello. */
	helloTimer: ReturnType<typeof setTimeout>;
	lastPingAt: number;
	latencyMs: number | null;
	/** Pings in a row that found the queue full. */
	stuck: number;
}

type Attempt = { state: "connecting" | "unreachable" | "offline"; at: number };

export class DeviceMesh extends EventEmitter<MeshEvents> {
	private readonly links = new Map<number, Link>();
	/** The link in use of each device. A second one can exist for a moment, while the way changes. */
	private readonly online = new Map<string, Link>();
	private readonly known: Map<string, KnownDevice>;
	private readonly attempts = new Map<string, Attempt>();
	private readonly seenIds = new Map<string, Set<string>>();
	private readonly handlers = new Map<string, RequestHandler>();
	private readonly authKey: Buffer;
	private readonly raws: RawStreams;
	private readonly tunnel: TunnelRoute;
	private readonly members: MemberRoute;
	private info: LocalInfo;
	private network: MeshNetworkView = { online: false, restricted: false, helping: false };
	private ticker: ReturnType<typeof setInterval> | null = null;
	private tickedAt = 0;
	private searches = 0;
	private viewed = "";
	private searchAt = 0;

	constructor(private readonly options: DeviceMeshOptions) {
		super();
		this.info = options.info;
		this.authKey = authKey(options.groupSecret);
		this.known = new Map(options.known.map((device) => [device.id, device]));
		this.raws = new RawStreams(options.transport);
		const deviceId = this.ownId();
		this.tunnel = new TunnelRoute({ ...options.tunnel, deviceId, groupSecret: options.groupSecret, transport: options.transport, raws: this.raws });
		this.members = new MemberRoute({
			deviceId,
			send: (id, frame, spare) => {
				const link = this.usable(id);
				return link !== null && options.transport.send(link.conn, encodeFrame(frame), spare);
			},
			reaches: (id) => this.usable(id) !== null && this.routeOf(id) !== "member",
			forwarders: () => [...this.online.keys()].filter((id) => this.usable(id)?.session.remote?.forwards && this.routeOf(id) !== "member"),
		}, this.raws, options.forward);
	}

	start(): void {
		if (this.ticker) return;
		const { deviceSeed, groupSecret, helpNetwork, bootstrap, transport } = this.options;
		this.searchSoon();
		this.tickedAt = Date.now();
		this.ticker = setInterval(() => this.tick(), TICK_MS);
		transport.start(
			{ topic: discoveryTopic(groupSecret).toString("hex"), seed: Buffer.from(deviceSeed).toString("hex"), helpNetwork, bootstrap },
			{
				network: ({ online, randomized, helping }) => {
					if (online && !this.network.online) this.searchSoon();
					this.network = { online, restricted: randomized, helping };
					this.emit("change");
				},
				attempt: (key, outcome) => this.attempted(key, outcome),
				opened: (connection) => this.opened(connection),
				data: (conn, bytes) => this.received(conn, bytes),
				closed: (conn) => this.closed(conn),
				rawSend: (raw, bytes) => this.raws.send(raw, bytes),
				rawClosed: (raw) => this.raws.closed(raw),
				record: (key, value) => this.tunnel.record(key, value),
			},
		);
	}

	async stop(): Promise<void> {
		if (this.ticker) clearInterval(this.ticker);
		this.ticker = null;
		this.tunnel.stop();
		this.raws.stop();
		await this.options.transport.stop();
		for (const conn of [...this.links.keys()]) this.closed(conn);
	}

	getNetwork(): MeshNetworkView {
		return this.network;
	}

	getTunnel(): MeshTunnelView {
		return this.tunnel.view();
	}

	allowTunnel(allowed: boolean): void {
		this.tunnel.allow(allowed);
		this.emit("change");
	}

	getForward(): MeshForwardView {
		return this.members.view();
	}

	/** The others hear it at once, and only then ask. */
	allowForward(allowed: boolean): void {
		this.members.allow(allowed);
		for (const link of this.online.values()) link.session.sayHello();
		this.emit("change");
	}

	getDevices(): MeshDeviceView[] {
		const known = [...this.known.values()].map(({ id, info, firstConnectedAt, lastConnectedAt }) => ({
			id,
			name: info.name,
			platform: info.platform,
			arch: info.arch,
			version: info.version,
			state: this.stateOf(id),
			firstConnectedAt,
			lastConnectedAt,
			latencyMs: this.online.get(id)?.latencyMs ?? null,
			route: this.routeOf(id),
			via: this.viaOf(id),
		}));
		const strangers = [...this.attempts]
			.filter(([id]) => !this.known.has(id) && this.stateOf(id) !== "offline")
			.map(([id]): MeshDeviceView => ({ id, name: null, platform: "other", arch: "?", version: "?", state: this.stateOf(id), firstConnectedAt: null, lastConnectedAt: null, latencyMs: null, route: null, via: null }));
		return [...known, ...strangers];
	}

	rename(name: string): void {
		this.info = { ...this.info, name };
		for (const link of this.online.values()) link.session.sayHello();
	}

	/** Off the list; a device that still knows the secret comes back when it connects again. */
	forget(deviceId: string): void {
		if (!this.known.has(deviceId)) return;
		const link = this.online.get(deviceId);
		if (link) this.drop(link);
		this.dropKnown(deviceId);
		this.knownChanged();
	}

	/**
	 * Resolves once the other dev3 has processed the event. With `safeToRepeat` a lost one is sent again under the same
	 * id until the time is up; the receiver drops copies it knows, but not after its own restart.
	 */
	async send(deviceId: string, payload: unknown, { timeoutMs = SEND_TIMEOUT_MS, safeToRepeat = false } = {}): Promise<SendOutcome> {
		const id = randomUUID();
		const deadline = Date.now() + timeoutMs;
		let left = false;
		for (;;) {
			const link = this.usable(deviceId);
			const remaining = deadline - Date.now();
			if (link && remaining > 0) {
				const answer = await link.session.ask("event", payload, safeToRepeat ? Math.min(remaining, RESEND_AFTER_MS) : remaining, id);
				if (answer.kind === "answered") return answer.message.type === "ack" ? "delivered" : "unknown";
				if (answer.kind === "lost") left = true;
			}
			if (!safeToRepeat || Date.now() >= deadline) return left ? "unknown" : "not-sent";
			await new Promise((resolve) => setTimeout(resolve, Math.min(250, Math.max(0, deadline - Date.now()))));
		}
	}

	async broadcast(payload: unknown): Promise<Map<string, SendOutcome>> {
		const ids = [...this.online.keys()].filter((id) => this.usable(id));
		return new Map(await Promise.all(ids.map(async (id) => [id, await this.send(id, payload)] as const)));
	}

	/** Never repeated on its own: after `unknown-result` only the caller knows whether asking again is safe. */
	async request(deviceId: string, method: string, params: unknown, timeoutMs = SEND_TIMEOUT_MS): Promise<unknown> {
		const link = this.usable(deviceId);
		const answer: Answer = link ? await link.session.ask("request", { method, params }, timeoutMs) : { kind: "not-sent" };
		if (answer.kind === "not-sent") throw new MeshRequestError("not-sent", "The device is not connected");
		if (answer.kind === "lost") throw new MeshRequestError("unknown-result", "The connection ended before the answer came");
		if (answer.message.type !== "response") throw new MeshRequestError(errorCode(answer.message), "The device refused the request");
		return isRecord(answer.message.payload) ? answer.message.payload.result : null;
	}

	handle(method: string, handler: RequestHandler): void {
		this.handlers.set(method, handler);
	}

	/** Milliseconds there and back, or null when no answer came. */
	async ping(deviceId: string): Promise<number | null> {
		const link = this.online.get(deviceId);
		if (!link) return null;
		link.lastPingAt = Date.now();
		const from = performance.now();
		const answer = await link.session.ask("ping", null, PING_TIMEOUT_MS);
		// A full queue says nothing about the other device, unless it stays full.
		link.stuck = answer.kind === "not-sent" ? link.stuck + 1 : 0;
		if (answer.kind !== "answered") return null;
		link.latencyMs = Math.round((performance.now() - from) * 10) / 10;
		this.emit("change");
		return link.latencyMs;
	}

	private usable(deviceId: string): Link | null {
		const link = this.online.get(deviceId);
		return link?.session.compatible ? link : null;
	}

	private stateOf(id: string): MeshLinkState {
		const remote = this.online.get(id)?.session;
		if (remote?.remote) return remote.compatible ? "connected" : "incompatible";
		const attempt = this.attempts.get(id);
		return attempt && Date.now() - attempt.at < VERDICT_MS ? attempt.state : "offline";
	}

	private routeOf(id: string): MeshDeviceView["route"] {
		const link = this.online.get(id);
		if (!link) return null;
		return link.way?.route ?? "direct";
	}

	private viaOf(id: string): string | null {
		return this.online.get(id)?.way?.via ?? null;
	}

	/** Lower is better. */
	private rank({ way }: Link): number {
		return way === null ? 0 : way.route === "member" ? 1 : 2;
	}

	private attempted(key: string, outcome: { state: "connecting" } | { state: "failed"; code: string }): void {
		const before = this.attempts.has(key) ? this.stateOf(key) : undefined;
		// A new try after a failed one stays "no direct connection" until it succeeds, instead of flickering.
		if (outcome.state === "connecting" && before === "unreachable") return;
		const state = outcome.state === "connecting" ? "connecting" : NO_DIRECT_PATH.test(outcome.code) ? "unreachable" : "offline";
		this.attempts.set(key, { state, at: Date.now() });
		if (before === state) return;
		const strangers = [...this.attempts.keys()].filter((id) => !this.known.has(id));
		if (strangers.length > MAX_STRANGERS) this.attempts.delete(strangers[0]);
		this.emit("change");
	}

	private opened({ conn, key, initiator, handshakeHash, raw }: OpenedConnection): void {
		const handshake = new Handshake({ authKey: this.authKey, initiator, localKey: this.options.deviceKey, remoteKey: Buffer.from(key, "hex"), handshakeHash });
		const link: Link = {
			conn,
			deviceId: key,
			initiator,
			raw,
			way: raw === null ? null : (this.raws.way(raw) ?? { route: "cloudflare", via: null }),
			frames: new FrameReader(HANDSHAKE_FRAME_LIMIT),
			handshake,
			session: new DeviceSession({
				info: () => ({ ...this.info, forwards: this.members.view().allowed }),
				forward: (frame) => this.members.receive(key, frame),
				write: (payload) => this.options.transport.send(conn, encodeFrame(payload)),
				close: () => this.drop(link),
				helloReceived: (info) => this.met(link, info),
				event: (message) => this.event(key, message),
				request: (message) => this.serve(key, message),
			}),
			helloTimer: setTimeout(() => this.options.transport.close(conn), HANDSHAKE_TIMEOUT_MS),
			lastPingAt: Date.now(),
			latencyMs: null,
			stuck: 0,
		};
		this.links.set(conn, link);
		const first = handshake.first();
		if (first) this.options.transport.send(conn, encodeFrame(first));
	}

	private received(conn: number, bytes: Buffer): void {
		const link = this.links.get(conn);
		if (!link) return;
		try {
			link.frames.push(bytes);
			for (let frame = link.frames.next(); frame && this.links.has(conn); frame = link.frames.next()) {
				if (link.handshake) this.authenticate(link, link.handshake, frame);
				else link.session.receive(frame);
			}
			this.options.transport.consumed(conn, bytes.byteLength);
		} catch {
			// Wrong secret, a broken or hostile peer: closed without a word, and without telling it why.
			this.drop(link);
		}
	}

	private authenticate(link: Link, handshake: Handshake, frame: Buffer): void {
		const { send, done } = handshake.receive(frame);
		if (send) this.options.transport.send(link.conn, encodeFrame(send));
		if (!done) return;
		link.handshake = null;
		link.frames.limit = MESSAGE_FRAME_LIMIT;
		this.options.transport.member(link.conn);
		if (link.raw !== null) this.raws.proven(link.raw);
		link.session.sayHello();
	}

	private met(link: Link, info: DeviceInfo): void {
		clearTimeout(link.helloTimer);
		if (!this.online.has(link.deviceId) && this.online.size >= MAX_KNOWN) return this.drop(link);
		if (this.online.get(link.deviceId) !== link && !this.takesOver(link)) return;
		const now = Date.now();
		const before = this.known.get(link.deviceId);
		this.known.set(link.deviceId, { id: link.deviceId, info, firstConnectedAt: before?.firstConnectedAt ?? now, lastConnectedAt: now });
		this.attempts.delete(link.deviceId);
		if (this.known.size > MAX_KNOWN) {
			const offline = [...this.known.values()].filter(({ id }) => !this.online.has(id)).sort((a, b) => a.lastConnectedAt - b.lastConnectedAt);
			if (offline[0]) this.dropKnown(offline[0].id);
		}
		this.knownChanged();
		if (link.latencyMs === null) void this.ping(link.deviceId);
	}

	/** Whether this link is the one to use from now on. Both devices must come to the same answer, or each closes the other's. */
	private takesOver(link: Link): boolean {
		const current = this.online.get(link.deviceId);
		if (!current) {
			this.online.set(link.deviceId, link);
			return true;
		}
		if (this.rank(current) < this.rank(link)) {
			// The other side believes the better way is dead. Only an answer on it tells.
			void this.ping(link.deviceId).then((latency) => {
				if (this.links.has(current.conn)) this.drop(latency === null ? current : link);
			});
			return false;
		}
		// Each went the same way to the other at the same moment: the one dialed by the lower id stays.
		const better = this.rank(link) < this.rank(current);
		if (!better && link.raw !== null && current.initiator !== link.initiator && link.initiator !== this.ownId() < link.deviceId) {
			this.drop(link);
			return false;
		}
		this.online.set(link.deviceId, link);
		if (!better) this.drop(current);
		else setTimeout(() => this.online.get(link.deviceId) !== current && this.drop(current), RETIRE_MS);
		return true;
	}

	private ownId(): string {
		return Buffer.from(this.options.deviceKey).toString("hex");
	}

	private event(deviceId: string, message: MeshMessage): void {
		const seen = this.seenIds.get(deviceId) ?? new Set();
		this.seenIds.set(deviceId, seen);
		if (seen.has(message.id)) return;
		this.emit("message", deviceId, message.payload);
		// Only now: an event whose listener threw was not processed, and its repetition must not be confirmed as if it was.
		seen.add(message.id);
		if (seen.size > SEEN_IDS_KEPT) seen.delete(seen.values().next().value as string);
	}

	private async serve(deviceId: string, message: MeshMessage): Promise<unknown> {
		const { method, params } = isRecord(message.payload) ? message.payload : {};
		const handler = typeof method === "string" ? this.handlers.get(method) : undefined;
		if (!handler) throw new MeshRequestError("unsupported", "No such method");
		return handler(deviceId, params);
	}

	private drop(link: Link): void {
		this.options.transport.close(link.conn);
		this.closed(link.conn);
	}

	private closed(conn: number): void {
		const link = this.links.get(conn);
		if (!link) return;
		this.links.delete(conn);
		clearTimeout(link.helloTimer);
		if (this.online.get(link.deviceId) === link) {
			this.online.delete(link.deviceId);
			const known = this.known.get(link.deviceId);
			if (known) this.known.set(link.deviceId, { ...known, lastConnectedAt: Date.now() });
			const spare = [...this.links.values()].find(({ deviceId, session }) => deviceId === link.deviceId && session.remote);
			if (spare) this.online.set(link.deviceId, spare);
			else this.searchSoon();
			// Over a forwarded connection nothing may be forwarded again.
			if (!spare || spare.way?.route === "member") this.members.gone(link.deviceId);
			this.knownChanged();
		}
		if (!this.known.has(link.deviceId)) this.attempts.delete(link.deviceId);
		link.session.ended();
	}

	private dropKnown(deviceId: string): void {
		this.known.delete(deviceId);
		this.attempts.delete(deviceId);
		this.seenIds.delete(deviceId);
	}

	private knownChanged(): void {
		this.emit("known", [...this.known.values()]);
		this.emit("change");
	}

	private tick(): void {
		const now = Date.now();
		const slept = now - this.tickedAt > SLEPT_MS;
		this.tickedAt = now;
		if (slept) this.searchSoon();
		for (const [id, link] of this.online) {
			if (!slept && now - link.lastPingAt < PING_EVERY_MS) continue;
			void this.ping(id).then((latency) => {
				if (latency === null && this.links.has(link.conn) && (link.stuck === 0 || link.stuck >= MAX_STUCK)) this.drop(link);
			});
		}
		const views = () => JSON.stringify([this.tunnel.view(), this.members.view()]);
		const before = this.viewed;
		this.raws.tick();
		const missing = this.missing();
		this.members.tick(missing.missing);
		this.tunnel.tick({ online: this.network.online, ...missing });
		this.viewed = views();
		if (this.viewed !== before) this.emit("change");
		const complete = this.known.size > 0 && [...this.known.keys()].every((id) => this.routeOf(id) === "direct");
		if (complete || now < this.searchAt) return;
		this.options.transport.refresh();
		this.searchAt = now + SEARCH_AGAIN_MS[Math.min(this.searches++, SEARCH_AGAIN_MS.length - 1)];
	}

	private missing(): { unreachable: string[]; missing: string[] } {
		const absent = [...new Set([...this.known.keys(), ...this.attempts.keys()])].filter((id) => !this.online.has(id));
		const unreachable = absent.filter((id) => this.stateOf(id) === "unreachable");
		return { unreachable, missing: absent.filter((id) => this.known.has(id) || this.stateOf(id) !== "offline") };
	}

	private searchSoon(): void {
		this.tunnel.hurry();
		this.searches = 0;
		this.searchAt = Date.now() + SEARCH_AGAIN_MS[0];
	}
}
