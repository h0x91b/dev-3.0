/** The mesh's network: one Bare process per dev3, started with the mesh and gone with it. */
import { existsSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createLogger } from "../logger";
import { spawn } from "../spawn";
import { FrameReader } from "./framing";
import { CONNECTION_WINDOW_BYTES, decodePipeFrame, encodeControl, encodeData, encodeRaw, type FromSidecar, PIPE_FRAME_LIMIT, type SidecarStart, type ToSidecar } from "./sidecar-protocol";
import type { MeshTransport, TransportEvents } from "./transport";

const log = createLogger("mesh-sidecar");

const RESTART_FIRST_MS = 1_000;
const RESTART_MAX_MS = 60_000;
/** A sidecar that lived this long starts its backoff over. */
const STABLE_MS = 60_000;
const STOP_TIMEOUT_MS = 4_000;
const STDERR_KEPT = 2_000;

export interface SidecarFiles {
	runtime: string;
	bundle: string;
}

/** Null in a build that ships no mesh (every stable one, for now). */
export function findSidecar(override = process.env.DEV3_MESH_SIDECAR_DIR, execPath = process.execPath): SidecarFiles | null {
	const beside = dirname(realpathSync(execPath));
	const dirs = override ? [override] : [resolve(beside, "..", "Resources", "app", "mesh"), join(beside, "mesh"), resolve(beside, "..", "Resources", "mesh")];
	for (const dir of dirs) {
		const files = { runtime: join(dir, process.platform === "win32" ? "bare.exe" : "bare"), bundle: join(dir, "mesh.bundle") };
		if (existsSync(files.runtime) && existsSync(files.bundle)) return files;
	}
	return null;
}

type SidecarProcess = ReturnType<typeof spawn>;

export class SidecarTransport implements MeshTransport {
	private process: SidecarProcess | null = null;
	private stopped = false;
	private restarts = 0;
	private restartTimer: ReturnType<typeof setTimeout> | null = null;
	private input: SidecarStart | null = null;
	private events: TransportEvents | null = null;
	/** Bytes given to the sidecar and not yet on the wire, per open connection. */
	private readonly queued = new Map<number, number>();
	private readonly raws = new Set<number>();

	constructor(private readonly files: SidecarFiles) {}

	get pid(): number | undefined {
		return this.process?.pid;
	}

	start(input: SidecarStart, events: TransportEvents): void {
		this.input = input;
		this.events = events;
		this.launch();
	}

	send(conn: number, bytes: Uint8Array, spare = 0): boolean {
		const queued = this.queued.get(conn);
		if (queued === undefined || queued + bytes.byteLength > CONNECTION_WINDOW_BYTES - spare) return false;
		this.queued.set(conn, queued + bytes.byteLength);
		this.write(encodeData(conn, bytes));
		return true;
	}

	consumed(conn: number, bytes: number): void {
		if (this.queued.has(conn)) this.tell({ t: "consumed", conn, bytes });
	}

	close(conn: number): void {
		this.tell({ t: "close", conn });
	}

	member(conn: number): void {
		this.tell({ t: "member", conn });
	}

	refresh(): void {
		this.tell({ t: "refresh" });
	}

	rawOpen(raw: number, initiator: boolean): void {
		// Between two sidecars nobody would ever answer.
		if (!this.process) return queueMicrotask(() => this.events?.rawClosed(raw));
		this.raws.add(raw);
		this.tell({ t: "raw-open", raw, initiator });
	}

	rawReceived(raw: number, bytes: Uint8Array): void {
		if (this.raws.has(raw)) this.write(encodeRaw(raw, bytes));
	}

	rawConsumed(raw: number, bytes: number): void {
		if (this.raws.has(raw)) this.tell({ t: "raw-consumed", raw, bytes });
	}

	rawClose(raw: number): void {
		if (this.raws.delete(raw)) this.tell({ t: "raw-close", raw });
	}

	publish(seed: string, value: Uint8Array, seq: number): void {
		this.tell({ t: "publish", seed, value: Buffer.from(value).toString("hex"), seq });
	}

	lookup(key: string): void {
		this.tell({ t: "lookup", key });
	}

	async stop(): Promise<void> {
		this.stopped = true;
		if (this.restartTimer) clearTimeout(this.restartTimer);
		const running = this.process;
		if (!running) return;
		this.tell({ t: "stop" });
		const killer = setTimeout(() => running.kill("SIGKILL"), STOP_TIMEOUT_MS);
		await running.exited;
		clearTimeout(killer);
	}

	private launch(): void {
		const startedAt = Date.now();
		const child = spawn([this.files.runtime, this.files.bundle], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
		this.process = child;
		log.info("Mesh sidecar started", { pid: child.pid });
		this.tell({ t: "start", ...(this.input as SidecarStart) });
		const stderr = tailOf(child.stderr);
		void this.read(child).catch((error) => {
			log.error("Mesh sidecar sent something unreadable", { error: String(error) });
			child.kill("SIGKILL");
		});
		void child.exited.then(async (code: number) => {
			if (this.process !== child) return;
			this.process = null;
			for (const conn of [...this.queued.keys()]) this.forget(conn);
			for (const raw of [...this.raws]) this.forgetRaw(raw);
			this.events?.network({ online: false, randomized: false, helping: false });
			if (this.stopped) return;
			if (Date.now() - startedAt >= STABLE_MS) this.restarts = 0;
			const delayMs = Math.min(RESTART_MAX_MS, RESTART_FIRST_MS * 2 ** this.restarts++);
			log.warn("Mesh sidecar ended, starting it again", { code, delayMs, stderr: await stderr });
			if (this.stopped) return;
			this.restartTimer = setTimeout(() => this.launch(), delayMs);
			this.restartTimer.unref?.();
		});
	}

	private async read(child: SidecarProcess): Promise<void> {
		const frames = new FrameReader(PIPE_FRAME_LIMIT);
		for await (const chunk of child.stdout as unknown as AsyncIterable<Uint8Array>) {
			frames.push(chunk);
			for (let frame = frames.next(); frame; frame = frames.next()) {
				const decoded = decodePipeFrame<FromSidecar>(frame);
				if ("control" in decoded) this.heard(decoded.control);
				else if ("raw" in decoded) this.raws.has(decoded.raw) && this.events?.rawSend(decoded.raw, decoded.bytes);
				else if (this.queued.has(decoded.conn)) this.events?.data(decoded.conn, decoded.bytes);
			}
		}
	}

	private heard(message: FromSidecar): void {
		switch (message.t) {
			case "network":
				return this.events?.network(message);
			case "peer":
				return this.events?.attempt(message.key, message);
			case "open":
				this.queued.set(message.conn, 0);
				return this.events?.opened({ ...message, handshakeHash: Buffer.from(message.handshakeHash, "hex") });
			case "closed":
				return this.forget(message.conn);
			case "raw-close":
				return this.forgetRaw(message.raw);
			case "record":
				return this.events?.record(message.key, Buffer.from(message.value, "hex"));
			case "consumed": {
				const queued = this.queued.get(message.conn);
				if (queued !== undefined) this.queued.set(message.conn, queued - message.bytes);
			}
		}
	}

	private forget(conn: number): void {
		if (this.queued.delete(conn)) this.events?.closed(conn);
	}

	private forgetRaw(raw: number): void {
		if (this.raws.delete(raw)) this.events?.rawClosed(raw);
	}

	private tell(message: ToSidecar): void {
		this.write(encodeControl(message));
	}

	private write(bytes: Buffer): void {
		const stdin = this.process?.stdin as { write(bytes: Uint8Array): unknown; flush(): unknown } | undefined;
		try {
			stdin?.write(bytes);
			stdin?.flush();
		} catch {
			// The process just died; its exit is handled in `launch`.
		}
	}
}

async function tailOf(stream: unknown): Promise<string> {
	let text = "";
	try {
		const decoder = new TextDecoder();
		for await (const chunk of stream as AsyncIterable<Uint8Array>) text = (text + decoder.decode(chunk, { stream: true })).slice(-STDERR_KEPT);
	} catch {
		// What was read is all there is.
	}
	return text.trim();
}
