/** One authenticated connection to one device: who is there, acknowledged messages, requests, ping. */
import { randomUUID } from "node:crypto";
import { MESH_MIN_PROTOCOL, MESH_PROTOCOL } from "../../shared/mesh";
import { FORWARD_MARK } from "./member-route";
import { type DeviceInfo, isRecord, type MeshMessage, type MessageType, MESSAGE_FRAME_LIMIT, parseDeviceInfo, parseMessage, speaksOurProtocol } from "./messages";

/** Far above what a person's devices say to each other; a device over it is broken or hostile. */
const MESSAGES_PER_SECOND = 100;
const MESSAGE_BURST = 300;
const MAX_REQUESTS_RUNNING = 16;

export type LocalInfo = Omit<DeviceInfo, "protocol" | "minProtocol" | "forwards">;
/** What became of a message: `lost` = it left this device, and whether it was processed there is unknown. */
export type Answer = { kind: "answered"; message: MeshMessage } | { kind: "lost" } | { kind: "not-sent" };

export interface SessionHost {
	info(): LocalInfo & Pick<DeviceInfo, "forwards">;
	/** Encrypted traffic of others, or for this device by way of the other one. */
	forward(frame: Buffer): void;
	/** False when the connection is gone or full. */
	write(payload: Buffer): boolean;
	close(reason: string): void;
	helloReceived(info: DeviceInfo): void;
	/** Runs once per message id, also when the device sent it again over a new connection. */
	event(message: MeshMessage): void;
	request(message: MeshMessage): Promise<unknown>;
}

export class MeshRequestError extends Error {
	constructor(public readonly code: string, message: string) {
		super(message);
	}
}

export class DeviceSession {
	remote: DeviceInfo | null = null;
	private readonly waiting = new Map<string, (answer: Answer) => void>();
	private budget = MESSAGE_BURST;
	private budgetAt = Date.now();
	private requestsRunning = 0;

	constructor(private readonly host: SessionHost) {}

	get compatible(): boolean {
		return this.remote !== null && speaksOurProtocol(this.remote);
	}

	sayHello(): void {
		this.write("device.hello", { ...this.host.info(), protocol: MESH_PROTOCOL, minProtocol: MESH_MIN_PROTOCOL });
	}

	/** Sends and waits for the one answer. `id` is given to send the same message again. */
	ask(type: "event" | "request" | "ping", payload: unknown, timeoutMs: number, id = randomUUID() as string, wrote: (sent: boolean) => void = () => {}): Promise<Answer> {
		return new Promise((resolve) => {
			const finish = (answer: Answer) => {
				clearTimeout(timer);
				this.waiting.delete(id);
				resolve(answer);
			};
			const timer = setTimeout(() => finish({ kind: "lost" }), timeoutMs);
			this.waiting.set(id, finish);
			const sent = this.write(type, payload, { id });
			wrote(sent);
			if (!sent) finish({ kind: "not-sent" });
		});
	}

	receive(frame: Buffer): void {
		if (frame[0] === FORWARD_MARK) {
			if (this.compatible) this.host.forward(frame);
			return;
		}
		if (!this.withinBudget()) return this.host.close("too many messages");
		const message = parseMessage(frame);
		if (!message) return this.host.close("malformed message");
		if (message.type === "device.hello") return this.hello(message);
		if (message.type === "ping") return void this.write("pong", null, { replyTo: message.id });
		if (message.replyTo && ["pong", "ack", "response", "error"].includes(message.type)) {
			this.waiting.get(message.replyTo)?.({ kind: "answered", message });
			return;
		}
		if (!this.compatible) return;
		if (message.type === "event") {
			this.host.event(message);
			this.write("ack", null, { replyTo: message.id });
		} else if (message.type === "request") void this.serve(message);
	}

	/** The connection is gone: nobody will answer what is still open. */
	ended(): void {
		for (const finish of [...this.waiting.values()]) finish({ kind: "lost" });
	}

	private hello(message: MeshMessage): void {
		const info = parseDeviceInfo(message.payload);
		if (!info) return this.host.close("malformed hello");
		this.remote = info;
		this.host.helloReceived(info);
	}

	private async serve(message: MeshMessage): Promise<void> {
		if (this.requestsRunning >= MAX_REQUESTS_RUNNING) return this.refuse(message, "busy");
		this.requestsRunning += 1;
		try {
			this.write("response", { result: (await this.host.request(message)) ?? null }, { replyTo: message.id });
		} catch (error) {
			// Only a code goes back: the text of an error can name a path.
			this.refuse(message, error instanceof MeshRequestError ? error.code : "failed");
		} finally {
			this.requestsRunning -= 1;
		}
	}

	private refuse(message: MeshMessage, code: string): void {
		this.write("error", { code }, { replyTo: message.id });
	}

	private write(type: MessageType, payload: unknown, { id = randomUUID() as string, replyTo }: { id?: string; replyTo?: string } = {}): boolean {
		const bytes = Buffer.from(JSON.stringify({ id, type, timestamp: Date.now(), replyTo, payload }));
		return bytes.byteLength <= MESSAGE_FRAME_LIMIT && this.host.write(bytes);
	}

	private withinBudget(): boolean {
		const now = Date.now();
		this.budget = Math.min(MESSAGE_BURST, this.budget + ((now - this.budgetAt) / 1000) * MESSAGES_PER_SECOND);
		this.budgetAt = now;
		this.budget -= 1;
		return this.budget >= 0;
	}
}

export function errorCode(message: MeshMessage): string {
	return isRecord(message.payload) && typeof message.payload.code === "string" ? message.payload.code.slice(0, 40) : "failed";
}
