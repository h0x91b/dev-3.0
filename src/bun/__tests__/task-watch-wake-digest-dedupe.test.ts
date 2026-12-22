import { describe, expect, it } from "vitest";
import { attentionKey, wakeBlockKeys } from "../../shared/task-watch-attention";
import { WAKE_MAX_LISTED, wrapTaskWatchWakeMessage, type WakeEvent } from "../../shared/task-watch-wake";

const event = (ref: string, id: string, version: string, kind: WakeEvent["kind"], prNumber: number | null = null): WakeEvent =>
	({ key: `p:${ref}`, ref, id, version, kind, prNumber, since: version });

describe("a wake notice and the native task_watch digest name the same events", () => {
	it("gives the digest one key per listed line, the very key it computes itself, and none for the cut ones", () => {
		const events = [
			event("seq:3102", "agent-exited", "2026-12-21T11:59:00.000Z", "agent-exited"),
			event("seq:3103", "pr-merged-open:2813", "2026-12-21T11:00:00.000Z", "pr-merged-open", 2813),
			event("seq:proj1234/12", "next-check", "2026-12-21T12:00:00.000Z", "next-check"),
			...Array.from({ length: 8 }, (_, i) => event(`seq:${4000 + i}`, "review-ready", `2026-12-21T10:0${i}:00.000Z`, "review-ready")),
		];
		const text = wrapTaskWatchWakeMessage(events, events.length - WAKE_MAX_LISTED);
		const keys = wakeBlockKeys(text);
		const listed = text.split("\n").filter((line) => line.startsWith("- <"));

		expect(listed).toHaveLength(WAKE_MAX_LISTED);
		expect(keys).toHaveLength(WAKE_MAX_LISTED);
		expect(new Set(keys).size).toBe(WAKE_MAX_LISTED);
		expect(keys).toContain(attentionKey("seq:3102", "agent-exited", "2026-12-21T11:59:00.000Z"));
		const all = events.map((e) => attentionKey(e.ref, e.id, e.version));
		expect(all.filter((key) => !keys.includes(key))).toHaveLength(events.length - WAKE_MAX_LISTED);
	});

	it("keys a merged PR and a due next check the way the digest does", () => {
		const text = wrapTaskWatchWakeMessage([
			event("seq:3103", "pr-merged-open:2813", "2026-12-21T11:00:00.000Z", "pr-merged-open", 2813),
			event("seq:proj1234/12", "next-check", "2026-12-21T12:00:00.000Z", "next-check"),
		]);
		expect(wakeBlockKeys(text).sort()).toEqual([
			attentionKey("seq:3103", "pr-merged-open:2813", "2026-12-21T11:00:00.000Z"),
			attentionKey("seq:proj1234/12", "next-check", "2026-12-21T12:00:00.000Z"),
		].sort());
	});
});
