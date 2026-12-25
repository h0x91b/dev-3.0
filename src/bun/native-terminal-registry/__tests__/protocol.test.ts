import { describe, expect, it } from "vitest";
import { decodeControl, decodeHello, encodeControl, errorMessage, evaluateHello, exitEvent, helloMessage, NATIVE_SESSION_PROTOCOL_VERSION, ownershipReply, ownershipRequest, resizeMessage, statusRequest, stoppingEvent, stopRequest, welcomeMessage, resizedReply } from "../protocol";

const V = NATIVE_SESSION_PROTOCOL_VERSION;

describe("native-session protocol v1", () => {
	it("round-trips every v1 control message through encode/decode", () => {
		for (const msg of [
			resizeMessage(120, 40),
			statusRequest(7),
			ownershipRequest(8, "claim"),
			ownershipRequest(9, "release"),
			ownershipRequest(10, "takeover"),
			resizedReply(11, 120, 40, 7),
			ownershipReply(8, "writer", true),
			stopRequest(),
			welcomeMessage(1, "alpha", "writer"),
			errorMessage("version-mismatch", 1, "nope"),
			stoppingEvent(),
			exitEvent(37),
			exitEvent(null),
		]) {
			expect(decodeControl(encodeControl(msg))).toEqual(msg);
		}
		// hello is version-agnostic and parsed by its own decoder, not decodeControl.
		expect(decodeHello(encodeControl(helloMessage("alpha", 1)))).toEqual(helloMessage("alpha", 1));
	});

	it("rejects non-JSON, wrong version, unknown types or actions, bad payloads, uncorrelated status and bad exit codes", () => {
		expect(decodeControl("{not json")).toBeNull();
		expect(decodeControl(JSON.stringify({ v: V + 1, type: "status", id: 1 }))).toBeNull();
		expect(decodeControl(JSON.stringify({ v: V, type: "nope" }))).toBeNull();
		expect(decodeControl(JSON.stringify({ v: V, type: "resize", cols: "x", rows: 1 }))).toBeNull();
		expect(
			decodeControl(JSON.stringify({ v: V, type: "welcome", id: 1, sessionId: "alpha", protocolVersion: V, role: "owner" })),
		).toBeNull();
		{
			expect(decodeControl(JSON.stringify({ v: V, type: "ownership", id: 3, action: "steal" }))).toBeNull();
			expect(decodeControl(JSON.stringify({ v: V, type: "ownership", id: 3 }))).toBeNull();
		}
		{
			expect(decodeControl(JSON.stringify({ v: V, type: "exit", code: "37" }))).toBeNull();
		}
		{
			expect(decodeControl(JSON.stringify({ v: V, type: "exit" }))).toBeNull();
		}
		{
			expect(decodeControl(JSON.stringify({ v: V, type: "status" }))).toBeNull();
			expect(decodeControl(JSON.stringify({ v: V, type: "status", id: 3 }))).not.toBeNull();
		}
	});

	it("evaluateHello accepts a matching hello (handing on the client pid) and returns one explicit error per failure mode", () => {
		const verdict = evaluateHello(encodeControl(helloMessage("alpha", 9)), "alpha");
		expect(verdict).toEqual({ ok: true, id: 9 });
		{
			const notHello = evaluateHello(JSON.stringify({ v: V, type: "status", id: 1 }), "alpha");
			expect(notHello).toMatchObject({ ok: false, error: { code: "bad-request" } });

			const badVersion = evaluateHello(JSON.stringify({ v: 2, type: "hello", sessionId: "alpha", id: 5 }), "alpha");
			expect(badVersion).toMatchObject({ ok: false, error: { code: "version-mismatch", id: 5 } });

			const wrongSession = evaluateHello(encodeControl(helloMessage("bravo", 6)), "alpha");
			expect(wrongSession).toMatchObject({ ok: false, error: { code: "not-found", id: 6 } });
		}
		{
			expect(evaluateHello(encodeControl(helloMessage("alpha", 9, 4711)), "alpha")).toEqual({
				ok: true, id: 9, clientPid: 4711,
			});
		}
	});
});
