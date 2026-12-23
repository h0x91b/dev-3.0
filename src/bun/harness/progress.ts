/**
 * When the meter line reminds the agent to tell the user something (`src/shared/harness-progress.ts`). Batches and past
 * reminders are read from the session's branch, so a restart or a compaction keeps them; time is this run's own, because
 * the hours an app was closed are no silence of the agent's. The words go into the call's stamp, so a sent line never changes.
 */
import { type HarnessProgressCadence, MAX_PROGRESS_REMINDERS } from "../../shared/harness-progress";

/** Active time since the last visible update and since the last reminder. Time spent waiting for the user or the provider is left out. */
export class QuietClock {
	private spent = 0;
	private from: number;
	private holds = 0;
	private updateAt = 0;
	private markAt = 0;

	constructor(private readonly now: () => number = Date.now) {
		this.from = now();
	}

	private active(): number {
		return this.spent + (this.holds > 0 ? 0 : Math.max(0, this.now() - this.from));
	}

	/** Stops the clock until the returned function is called; holds may overlap. */
	hold(): () => void {
		if (this.holds === 0) this.spent = this.active();
		this.holds++;
		let held = true;
		return () => {
			if (!held) return;
			held = false;
			if (--this.holds === 0) this.from = this.now();
		};
	}

	updated(): void {
		this.updateAt = this.markAt = this.active();
	}

	reminded(): void {
		this.markAt = this.active();
	}

	read(): { sinceUpdate: number; sinceMark: number } {
		const at = this.active();
		return { sinceUpdate: at - this.updateAt, sinceMark: at - this.markAt };
	}
}

interface Entry {
	type: string;
	customType?: string;
	data?: unknown;
	message?: { role?: string; stopReason?: string; content?: unknown };
}

/** What a call's stamp says of its turn and its reminder; null for any other entry. */
type StampReader = (entry: Entry) => { turnAt: number; progress?: string } | null;

const blocksOf = (content: unknown): { type?: string; text?: unknown }[] => (Array.isArray(content) ? content : typeof content === "string" ? [{ type: "text", text: content }] : []);

/** Whether the chat draws anything for this text: blanks, invisible characters, an empty fence and link definitions leave no trace. */
function readable(text: string): boolean {
	const drawn = text.replace(/^ {0,3}(?:`{3,}|~{3,}).*$/gm, "").replace(/^ {0,3}\[[^\]]+\]:\s*\S+.*$/gm, "");
	return /[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(drawn);
}

/** Whether the user can read something in this message, prose or a card: thoughts and tool calls are not an update. */
export function visibleUpdate(message: { role?: string; stopReason?: string; content?: unknown } | undefined): boolean {
	if (message?.role !== "assistant" || message.stopReason === "error" || message.stopReason === "aborted") return false;
	return blocksOf(message.content).some((block) => block.type === "text" && typeof block.text === "string" && readable(block.text));
}

export interface Silence {
	/** Tool batches since the last visible update. */
	batches: number;
	/** Those since the newest reminder the agent answered with work alone. */
	sinceReminder: number;
	/** Reminders given since that update. */
	reminders: number;
	/** The newest reminder went out with a call that failed: the agent never read it. */
	owed: boolean;
}

/** This turn's silence so far. `turnAt` names the turn, as its stamps do; a batch is one message, however many calls it makes. */
export function silenceOf(branch: readonly Entry[], turnAt: number, stampOf: StampReader): Silence {
	let silence: Silence = { batches: 0, sinceReminder: 0, reminders: 0, owed: false };
	let inTurn = false;
	let reminded = false;
	for (const entry of branch) {
		const stamp = stampOf(entry);
		if (stamp) {
			inTurn = stamp.turnAt === turnAt;
			reminded = stamp.progress !== undefined;
			continue;
		}
		const { type, message } = entry;
		if (type !== "message" || message?.role !== "assistant" || !inTurn) continue;
		if (message.stopReason === "error" || message.stopReason === "aborted") {
			silence.owed ||= reminded;
			reminded = false;
			continue;
		}
		if (visibleUpdate(message)) silence = { batches: 0, sinceReminder: 0, reminders: 0, owed: false };
		else if (reminded) silence = { ...silence, sinceReminder: 0, reminders: silence.reminders + 1, owed: false };
		reminded = false;
		if (blocksOf(message.content).some((block) => block.type === "toolCall")) {
			silence.batches++;
			silence.sinceReminder++;
		}
	}
	return silence;
}

/** Whether the request being made reminds the agent. Time alone is not enough: with no finished work there is nothing to tell. */
export function reminderDue(silence: Silence, sinceMarkMs: number, cadence: HarnessProgressCadence): boolean {
	if (silence.reminders >= MAX_PROGRESS_REMINDERS || silence.batches === 0) return false;
	const wait = 2 ** silence.reminders;
	return silence.owed || silence.sinceReminder >= cadence.batches * wait || sinceMarkMs >= cadence.ms * wait;
}

export function progressReminder(batches: number, quiet: string): string {
	return `the user has seen no update for ${quiet} and ${batches} tool ${batches === 1 ? "batch" : "batches"}. Optional, the work comes first: if work remains, put a short one in their language (result, change, next step) beside your next useful tool call in the same message, or skip it if it would interrupt; never stop or yield just to report. If the work is done, give the final answer`;
}
