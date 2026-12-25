/**
 * The native terminal's per-viewer bridge state (seq 1300).
 *
 * Two invariants the remote path depends on: a viewer either resumes exactly
 * where it stopped or is told the screen was replaced (never a silent gap), and
 * exactly one viewer holds the write lease at any moment while viewers remain.
 */
import { describe, it, expect } from "vitest";
import { NativeBridgeJournal, NativeClientLease } from "../native-terminal-bridge";

describe("NativeBridgeJournal", () => {
	it("sends a level viewer nothing, and a reconnecting one only the frames it missed", () => {
		const journal = new NativeBridgeJournal();
		journal.push("one");

		expect(journal.replayFrom(1)).toEqual({ seq: 1, data: "", resumed: true });
		// A watermark ahead of us (stale reconnect ordering) must never rewind either.
		expect(journal.replayFrom(9)).toEqual({ seq: 1, data: "", resumed: true });

		journal.push("two");
		journal.push("three");
		expect(journal.replayFrom(1)).toEqual({ seq: 3, data: "twothree", resumed: true });
	});

	it("resumes a viewer whose missing range survived the cap, and resyncs one whose watermark was evicted", () => {
		const journal = new NativeBridgeJournal(8);
		journal.push("aaaa");
		journal.push("bbbb");
		journal.push("cccc"); // evicts "aaaa"

		// Eviction alone is not a gap: frames 2 and 3 are exactly what seq 1 missed.
		expect(journal.headSeq).toBe(2);
		expect(journal.replayFrom(1)).toEqual({ seq: 3, data: "bbbbcccc", resumed: true });
		expect(journal.resyncCount).toBe(0);

		journal.push("dddd"); // frames 1 and 2 are gone

		expect(journal.headSeq).toBe(3);
		const replay = journal.replayFrom(1);

		expect(replay).toEqual({ seq: 4, data: "ccccdddd", resumed: false, reset: "pressure" });
		expect(journal.resyncCount).toBe(1);
	});
});

describe("NativeClientLease", () => {
	it("moves the lease atomically on takeover", () => {
		const lease = new NativeClientLease<string>();
		lease.attach("desktop");
		lease.attach("browser");

		expect(lease.claim("browser")).toEqual({ writer: "browser", previous: "desktop" });
		expect(lease.roleOf("desktop")).toBe("observer");
		expect(lease.roleOf("browser")).toBe("writer");
		// Re-claiming is a no-op, not a second transfer.
		expect(lease.claim("browser")).toBeNull();
	});

	it("promotes a remaining viewer when the writer disconnects", () => {
		const lease = new NativeClientLease<string>();
		lease.attach("desktop");
		lease.attach("browser");

		expect(lease.detach("desktop")).toEqual({ writer: "browser", previous: "desktop" });
		expect(lease.canWrite("browser")).toBe(true);
	});
});
