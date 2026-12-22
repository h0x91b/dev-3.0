import type { ExtensionFailureEvent } from "../../shared/extension-failures";
import { describeExtensionState, type ExtensionStatusEntry } from "../../shared/extension-status";
import type { ExtensionDevResult } from "../../shared/extension-dev";

/** With a window open, how long a version may take to show what it does. */
export const RELOAD_TIMEOUT_MS = 15_000;
/** A view that drew may still crash in its first effects, so success is held this long. */
const OK_SETTLE_MS = 700;
const FAILED_SETTLE_MS = 200;
/** A tool card or reply block may match nothing in the conversation, so it is waited for, never required. */
const CONVERSATION_SETTLE_MS = 3_000;

export interface ReloadObservation {
	entry: ExtensionStatusEntry;
	/** Browser windows connected to the dev host now. */
	windows: number;
	now: number;
}

export type ReloadVerdict =
	| { kind: "outcome"; result: ExtensionDevResult; reason?: string; failure?: ExtensionFailureEvent }
	/** A failure that came after the outcome. */
	| { kind: "late-failure"; failure: ExtensionFailureEvent };

const failureKey = (failure: ExtensionFailureEvent | undefined): string => (failure ? [failure.kind, failure.itemId ?? "", failure.message].join("\u0000") : "");

/** Turns a stream of status readings into exactly one outcome per version of the extension's code. */
export class ReloadTracker {
	private pending = false;
	private targetItem: string | null = null;
	private hoped: readonly string[] = [];
	private openMs = 0;
	private lastNow: number | null = null;
	private candidate: { key: string; since: number } | null = null;
	private reportedFailure = "";

	/** `targetItem`: the board view the window was sent to, which must be drawn before the version counts as working. `hoped`: items worth a longer wait. */
	begin(targetItem: string | null, hoped: readonly string[] = []): void {
		this.hoped = hoped;
		this.pending = true;
		this.targetItem = targetItem;
		this.openMs = 0;
		this.lastNow = null;
		this.candidate = null;
		this.reportedFailure = "";
	}

	get isPending(): boolean {
		return this.pending;
	}

	/** Ends the current version without an outcome of its own, e.g. because a newer one replaced it. */
	cancel(): void {
		this.pending = false;
	}

	observe({ entry, windows, now }: ReloadObservation): ReloadVerdict | null {
		if (!this.pending) return this.lateFailure(entry);
		// Only time with a window open counts: with none, nothing could have run.
		if (windows > 0 && this.lastNow !== null) this.openMs += now - this.lastNow;
		this.lastNow = now;
		const drawn = this.targetItem === null || entry.rendered.includes(this.targetItem);
		const result = entry.state === "failed" ? "failed" : entry.state === "running" && drawn ? "ok" : null;
		if (!result) {
			this.candidate = null;
			return this.openMs >= RELOAD_TIMEOUT_MS ? this.finish({ kind: "outcome", result: "timeout", reason: this.timeoutReason(entry) }) : null;
		}
		const key = `${result}\u0000${failureKey(entry.failure)}`;
		if (this.candidate?.key !== key) this.candidate = { key, since: now };
		if (now - this.candidate.since < (result === "failed" ? FAILED_SETTLE_MS : this.hoped.some((id) => !entry.rendered.includes(id)) ? CONVERSATION_SETTLE_MS : OK_SETTLE_MS)) return null;
		this.reportedFailure = failureKey(entry.failure);
		return this.finish({ kind: "outcome", result, ...(entry.failure ? { failure: entry.failure } : {}) });
	}

	private finish(verdict: ReloadVerdict): ReloadVerdict {
		this.pending = false;
		return verdict;
	}

	private lateFailure(entry: ExtensionStatusEntry): ReloadVerdict | null {
		const key = failureKey(entry.failure);
		if (!entry.failure || key === this.reportedFailure) return null;
		this.reportedFailure = key;
		return { kind: "late-failure", failure: entry.failure };
	}

	private timeoutReason(entry: ExtensionStatusEntry): string {
		if (entry.state === "running") return `its plugin runs, but ${this.targetItem} was not drawn; open the printed URL again, with its view= part`;
		return describeExtensionState(entry);
	}
}
