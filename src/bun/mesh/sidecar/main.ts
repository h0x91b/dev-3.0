/**
 * The mesh sidecar. Runs in Bare, not in Bun: Bun panics on the libuv calls of Hyperswarm's native UDP addon.
 * It finds the group on the DHT and moves bytes. It never sees the group secret, only the topic made from it, and it
 * trusts nobody: whether a connection belongs to the group is decided in dev3 (`../device-mesh.ts`).
 */
import Pipe from "bare-pipe";
import HyperDHT, { type NoiseConnection } from "hyperdht";
import Hyperswarm from "hyperswarm";
import { FrameReader } from "../framing";
import { CONNECTION_WINDOW_BYTES, decodePipeFrame, encodeControl, encodeData, type FromSidecar, PIPE_FRAME_LIMIT, type SidecarStart, type ToSidecar } from "../sidecar-protocol";
import { openOutput } from "./output";

/** Strangers who learned the topic can connect too. Above this many, the oldest that proved nothing makes room. */
const MAX_CONNECTIONS = 64;
/** Accepted connections that have not sent a byte yet, counted apart. */
const MAX_SILENT = 32;
const SILENT_MS = 10_000;
/** The stack takes messages of 16 MiB and does not slow a sender down; dev3 never has more than this on the way. */
const MAX_MESSAGE_BYTES = 128 * 1024;
const MAX_BUFFERED_BYTES = 1024 * 1024;
const MEMORY_GUARD_MS = 100;
/** Per kind of record this machine keeps for others while it helps the network; the library's own limit is 65,536. */
const MAX_CACHED_RECORDS = 4_096;
const NETWORK_POLL_MS = 5_000;
/** Nodes asked which port they see, and how often at most. */
const PORT_WITNESSES = 5;
const PORT_CHECK_MS = 20_000;
const GOODBYE_MS = 2_000;

const input = new Pipe(0);
const output = openOutput(leave);
const say = (message: FromSidecar) => output(encodeControl(message));

interface Connection {
	stream: NoiseConnection;
	/** Sent to dev3 and not consumed there yet. */
	unread: number;
	/** Taken from dev3 and still in the stream's queue. */
	unsent: number;
	member: boolean;
}

const connections = new Map<number, Connection>();
let lastConn = 0;
let swarm: Hyperswarm | null = null;
let discovery: { refresh(): Promise<unknown> } | null = null;
let leaving = false;

function start({ topic, seed, helpNetwork, bootstrap }: SidecarStart): void {
	if (swarm) return;
	const dht = new HyperDHT({ ...(bootstrap && { bootstrap, host: "127.0.0.1" }), maxSize: MAX_CACHED_RECORDS, ...(helpNetwork ? {} : { ephemeral: true }) });
	swarm = new Hyperswarm({ dht, seed: Buffer.from(seed, "hex"), maxPeers: Number.POSITIVE_INFINITY });
	watchAttempts(swarm);
	holdSilentConnections(swarm);
	setInterval(guardMemory, MEMORY_GUARD_MS);
	swarm.on("connection", opened);
	watchNetwork(swarm);
	discovery = swarm.join(Buffer.from(topic, "hex"));
}

/**
 * Hyperswarm hears of an accepted connection only once the other side has sent something in it. The side that dialed
 * always speaks first (`../handshake.ts`), so a connection that stays silent is of no use to dev3.
 */
function holdSilentConnections({ server }: Hyperswarm): void {
	const listeners = server.listeners("connection") as ((stream: NoiseConnection) => void)[];
	if (listeners.length !== 1) throw new Error("Hyperswarm changed how it takes connections");
	const silent = new Set<NoiseConnection>();
	server.removeAllListeners("connection");
	server.on("connection", (stream: NoiseConnection) => {
		stream.on("error", () => {});
		if (silent.size >= MAX_SILENT) silent.values().next().value?.destroy();
		silent.add(stream);
		const timer = setTimeout(() => stream.destroy(), SILENT_MS);
		const spoke = () => {
			clearTimeout(timer);
			silent.delete(stream);
		};
		stream.once("close", spoke);
		stream.once("readable", () => {
			if (stream.destroyed || stream.rawBytesRead === 0) return;
			spoke();
			listeners[0](stream);
		});
	});
}

function guardMemory(): void {
	for (const { stream } of connections.values()) {
		if (stream._len > MAX_MESSAGE_BYTES || (stream.rawStream?._readableState.buffered ?? 0) > MAX_BUFFERED_BYTES) stream.destroy();
	}
}

/** Hyperswarm does not say why an attempt failed, and "found, but no direct path" is what a person needs to know. */
function watchAttempts({ dht }: Hyperswarm): void {
	const connect = dht.connect.bind(dht);
	dht.connect = (key, options) => {
		const stream = connect(key, options);
		const peer = Buffer.from(key).toString("hex");
		let done = false;
		say({ t: "peer", key: peer, state: "connecting" });
		stream.once("open", () => (done = true));
		stream.on("error", (error: Error & { code?: string }) => {
			if (!done) say({ t: "peer", key: peer, state: "failed", code: String(error.code ?? "UNKNOWN") });
			done = true;
			void checkPorts();
		});
		return stream;
	};
}

let randomized = false;
let portsCheckedAt = 0;
let portsKnown = false;
let reportNetwork = () => {};

/**
 * Whether every node sees this machine under another port: then no direct link to a device in the same situation.
 * Asked here, because HyperDHT keeps its first answer when the person switches a VPN on or off.
 */
async function checkPorts(): Promise<void> {
	const dht = swarm?.dht;
	if (!dht || leaving || Date.now() - portsCheckedAt < PORT_CHECK_MS) return;
	portsCheckedAt = Date.now();
	const { socket } = dht;
	const seen = await Promise.all(dht.toArray({ limit: PORT_WITNESSES }).map((node) => dht.ping(node, { socket, retry: false }).then(({ to }) => to.port, () => null)));
	const ports = seen.filter((port) => port !== null);
	if (ports.length < 3) {
		// Right after the start few nodes are known, so the next poll asks again.
		portsCheckedAt = 0;
		return;
	}
	portsKnown = true;
	randomized = new Set(ports).size === ports.length;
	reportNetwork();
}

function watchNetwork({ dht }: Hyperswarm): void {
	let last = "";
	const report = () => {
		const now: FromSidecar = { t: "network", online: dht.online, randomized, helping: !dht.ephemeral };
		if (JSON.stringify(now) === last) return;
		last = JSON.stringify(now);
		say(now);
	};
	reportNetwork = report;
	dht.on("ready", () => void checkPorts());
	dht.on("network-change", () => {
		portsCheckedAt = 0;
		portsKnown = false;
		void checkPorts();
	});
	for (const event of ["ready", "network-change", "network-update", "nat-update", "persistent", "ephemeral"]) dht.on(event, report);
	setInterval(() => {
		if (!portsKnown) void checkPorts();
		report();
	}, NETWORK_POLL_MS);
}

function opened(stream: NoiseConnection): void {
	stream.on("error", () => {});
	if (leaving) return void stream.destroy();
	if (connections.size >= MAX_CONNECTIONS) [...connections.values()].find(({ member }) => !member)?.stream.destroy();
	void checkPorts();
	const conn = ++lastConn;
	const connection: Connection = { stream, unread: 0, unsent: 0, member: false };
	connections.set(conn, connection);
	say({
		t: "open",
		conn,
		key: Buffer.from(stream.remotePublicKey).toString("hex"),
		initiator: stream.isInitiator,
		handshakeHash: Buffer.from(stream.handshakeHash).toString("hex"),
	});
	stream.on("data", (bytes: Buffer) => {
		for (let at = 0; at < bytes.byteLength; at += CONNECTION_WINDOW_BYTES) output(encodeData(conn, bytes.subarray(at, at + CONNECTION_WINDOW_BYTES)));
		connection.unread += bytes.byteLength;
		if (connection.unread >= CONNECTION_WINDOW_BYTES) stream.pause();
	});
	stream.on("drain", () => sent(conn, connection));
	stream.on("end", () => stream.end());
	stream.on("close", () => {
		connections.delete(conn);
		say({ t: "closed", conn });
	});
}

function sent(conn: number, connection: Connection): void {
	if (connection.unsent > 0) say({ t: "consumed", conn, bytes: connection.unsent });
	connection.unsent = 0;
}

function heard(message: ToSidecar): void {
	switch (message.t) {
		case "start":
			return start(message);
		case "close":
			connections.get(message.conn)?.stream.destroy();
			return;
		case "member": {
			const connection = connections.get(message.conn);
			if (connection) connection.member = true;
			return;
		}
		case "consumed": {
			const connection = connections.get(message.conn);
			if (!connection) return;
			connection.unread -= message.bytes;
			if (connection.unread < CONNECTION_WINDOW_BYTES) connection.stream.resume();
			return;
		}
		case "refresh":
			for (const stream of swarm?.connections ?? []) stream.sendKeepAlive();
			discovery?.refresh().catch(() => {});
			return;
		case "stop":
			return leave();
	}
}

/** Takes this device off the DHT, but never waits long for a network that may be gone. */
function leave(): void {
	if (leaving) return;
	leaving = true;
	const exit = () => Bare.exit(0);
	setTimeout(exit, GOODBYE_MS);
	if (swarm) swarm.destroy().then(exit, exit);
	else exit();
}

const frames = new FrameReader(PIPE_FRAME_LIMIT);
input.on("data", (chunk: Buffer) => {
	frames.push(chunk);
	for (let frame = frames.next(); frame; frame = frames.next()) {
		const decoded = decodePipeFrame<ToSidecar>(frame);
		if ("control" in decoded) {
			heard(decoded.control);
			continue;
		}
		const connection = connections.get(decoded.conn);
		if (!connection) continue;
		connection.unsent += decoded.bytes.byteLength;
		if (connection.stream.write(decoded.bytes)) sent(decoded.conn, connection);
	}
});
// dev3 is gone, however it went: a sidecar never outlives it.
input.on("end", leave);
input.on("close", leave);
input.on("error", leave);
