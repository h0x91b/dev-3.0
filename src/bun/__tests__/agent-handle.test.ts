import { afterEach, describe, expect, it } from "vitest";
import { decodeAgentHandle, encodeAgentHandle } from "../../shared/agent-handle";
import type { ScheduledMessageAuthor } from "../../shared/types";

/** The shape a real tmux sender has: UUID conversation, UUID server token, `pid@<ps lstart>`. */
const AGENT: ScheduledMessageAuthor = {
	paneId: "%14",
	sessionId: "3f6c2a1e-8b7d-4c19-9e2f-5a0b7c3d1e42",
	paneToken: "d1a7f0c2-6e3b-4a95-8c1d-2b9e4f7a0c63",
	agentProcess: "48213@Mon Oct 26 21:02:11 2026",
};

const roundTrip = (author: ScheduledMessageAuthor) => decodeAgentHandle(encodeAgentHandle(author));
const bytesOf = (handle: string) => Buffer.from(handle, "base64url");

describe("agent handles — lossless", () => {
	const savedTz = process.env.TZ;
	afterEach(() => {
		process.env.TZ = savedTz;
	});

	it("round-trips the exact binding as one shell word, native pane ids, missing conversations, non-UUID ids and every start text", () => {
		const handle = encodeAgentHandle(AGENT);
		expect(decodeAgentHandle(handle), "round-trips the exact binding and is one shell word").toEqual(AGENT);
		expect(handle, "round-trips the exact binding and is one shell word").toMatch(/^[A-Za-z0-9_-]+$/);
		// version 1 + pane 2 + two UUIDs 2×17 + process 1+3+5: every field took its compact form.
		expect(bytesOf(handle), "round-trips the exact binding and is one shell word").toHaveLength(46);
		expect(handle, "round-trips the exact binding and is one shell word").toHaveLength(62);
		for (const author of [
			{ ...AGENT, paneId: "pane-1" },
			{ ...AGENT, paneId: "pane-12", paneToken: "native-s2" },
			{ ...AGENT, paneId: "%0" },
			{ ...AGENT, sessionId: null },
			{ ...AGENT, sessionId: "conv-1234", paneToken: "gen-1" },
			{ ...AGENT, sessionId: AGENT.sessionId!.toUpperCase() },
			{ ...AGENT, paneId: "weird pane/ü", sessionId: "ü-session" },
			{ ...AGENT, paneId: "%07" },
		]) {
			expect(roundTrip(author), "round-trips native pane ids, a missing conversation, and ids that are not lowercase UUIDs").toEqual(author);
		}
		for (const agentProcess of [
			"7@Thu Jan 1 00:00:00 1970",
			"4294967295@Tue Feb 29 23:59:59 2028",
			"48213@Mon Oct 5 09:00:00 2026",
			"48213@Mon Oct  5 09:00:00 2026", // unnormalized spacing
			"48213@Tue Oct 26 21:02:11 2026", // weekday that does not match the date
			"48213@lun. oct. 26 21:02:11 2026", // localized `ps`
			"48213@Mon Oct 26 21:02:11 2026 +0200",
			"48213@Mon Oct 26 25:02:11 2026",
			"48213@x",
		]) {
			expect(roundTrip({ ...AGENT, agentProcess }), "round-trips every start text exactly, compact or not").toEqual({ ...AGENT, agentProcess });
		}
	});

	it("rejects an old #2062 handle, a raw pane id, junk, a truncated or extended handle and another version", () => {
		const handle = encodeAgentHandle(AGENT);
		const bytes = bytesOf(handle);
		const wrongVersion = Buffer.from([9, ...bytes.subarray(1)]).toString("base64url");
		const trailing = Buffer.from([...bytes, 0]).toString("base64url");
		for (const bad of [
			"a1.WyIlMTQiLG51bGwsInRvayIsIjFAeCJd", "%14", "", "!!!", handle.slice(0, -2), handle.slice(0, 10), wrongVersion, trailing,
		]) {
			expect(decodeAgentHandle(bad)).toBeNull();
		}
	});
});
