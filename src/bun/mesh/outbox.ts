/** Events for one device that may be sent again: each processed once, in the order they were given, over any number of connections. */
import { randomUUID } from "node:crypto";
import type { Answer } from "./device-session";
import { MESSAGE_FRAME_LIMIT } from "./messages";

/** `unknown`: it left this device, but the other side did not confirm it. */
export type SendOutcome = "delivered" | "unknown" | "not-sent";

const FULL_QUEUE_MS = 50;
/** What a message needs around its payload. */
const ENVELOPE_BYTES = 512;
/** Well below what `DeviceSession` takes before it calls the sender hostile and hangs up. */
const PER_SECOND = 80;
const BURST = 100;

interface Entry {
	id: string;
	payload: unknown;
	/** Under way on the connection of now. */
	underWay: boolean;
	left: boolean;
	finish(outcome: SendOutcome): void;
}

export class Outbox {
	private readonly entries = new Set<Entry>();
	private timer: ReturnType<typeof setTimeout> | null = null;
	private budget = BURST;
	private budgetAt = Date.now();

	/** `write` puts it on the connection in use, and is null while there is none. False from `wrote`: no room, nothing was sent. */
	constructor(private readonly write: () => ((payload: unknown, id: string, wrote: (sent: boolean) => void) => Promise<Answer>) | null) {}

	send(payload: unknown, timeoutMs: number): Promise<SendOutcome> {
		// It would never fit, and would hold up everything behind it.
		if (Buffer.byteLength(JSON.stringify(payload) ?? "") > MESSAGE_FRAME_LIMIT - ENVELOPE_BYTES) return Promise.resolve("not-sent");
		return new Promise((resolve) => {
			const entry: Entry = {
				id: randomUUID(),
				payload,
				underWay: false,
				left: false,
				finish: (outcome) => {
					clearTimeout(timer);
					this.entries.delete(entry);
					resolve(outcome);
				},
			};
			const timer = setTimeout(() => entry.finish(entry.left ? "unknown" : "not-sent"), timeoutMs);
			this.entries.add(entry);
			this.pump();
		});
	}

	/** Also called when the device connects. */
	pump(): void {
		const now = Date.now();
		this.budget = Math.min(BURST, this.budget + ((now - this.budgetAt) / 1000) * PER_SECOND);
		this.budgetAt = now;
		for (const entry of this.entries) {
			if (entry.underWay) continue;
			const write = this.write();
			if (!write) return;
			if (this.budget < 1) return this.later();
			let sent = false;
			const answer = write(entry.payload, entry.id, (ok) => (sent = ok));
			// A later one must not overtake it.
			if (!sent) return this.later();
			this.budget -= 1;
			entry.underWay = entry.left = true;
			void answer.then((result) => {
				if (result.kind === "answered") return entry.finish(result.message.type === "ack" ? "delivered" : "unknown");
				entry.underWay = false;
				this.later();
			});
		}
	}

	private later(): void {
		this.timer ??= setTimeout(() => {
			this.timer = null;
			this.pump();
		}, FULL_QUEUE_MS);
	}
}
