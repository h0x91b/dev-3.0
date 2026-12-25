/**
 * The native terminal's in-band bridge framing (seq 1300).
 *
 * The same wire carries tmux's bare terminal text and the native backend's
 * framed messages, so the decoder's most important property is that it says
 * "not mine" for anything it does not fully understand — a truncated, foreign
 * version, or plain-text frame must fall through to the terminal untouched
 * rather than throw or half-parse.
 */
import { describe, it, expect } from "vitest";
import { attachMessage, decodeNativeStreamMessage, encodeNativeStreamMessage, outputMessage, NATIVE_STREAM_PROTOCOL_VERSION } from "../../shared/native-terminal-stream";

const ATTACH = {
	seq: 7,
	role: "writer" as const,
	sessionId: "dev3-task-abc",
	paneId: "dev3-task-abc:0",
	hostPid: 100,
	shellPid: 101,
	resumed: true,
};

describe("native stream framing", () => {
	it("round-trips an attach with its replay payload, carrying a reset reason only when the screen is replaced", () => {
		const decoded = decodeNativeStreamMessage(attachMessage(ATTACH, "hello\r\n"));

		expect(decoded?.header).toEqual({ t: "attach", v: NATIVE_STREAM_PROTOCOL_VERSION, ...ATTACH });
		expect(decoded?.payload).toBe("hello\r\n");

		// A reset reason rides along only when the screen is being replaced.
		const rebuilt = decodeNativeStreamMessage(
			attachMessage({ ...ATTACH, resumed: false, reset: "pressure" }, "screen"),
		);

		expect(rebuilt?.header).toMatchObject({ resumed: false, reset: "pressure" });
		expect(decodeNativeStreamMessage(attachMessage(ATTACH, ""))?.header).not.toHaveProperty("reset");
	});

	it("keeps a payload containing the frame marker intact", () => {
		// Terminal output can legitimately contain escape sequences; only the FIRST
		// header is consumed, everything after it is opaque bytes.
		const payload = `tail ${outputMessage(1, "inner")}`;
		const decoded = decodeNativeStreamMessage(outputMessage(9, payload));

		expect(decoded?.header).toMatchObject({ seq: 9 });
		expect(decoded?.payload).toBe(payload);
	});

	it("refuses a truncated, malformed, or foreign-version frame", () => {
		expect(decodeNativeStreamMessage("\x1b_dev3nt;{\"t\":\"o\",\"v\":1,\"seq\":1}")).toBeNull();
		expect(decodeNativeStreamMessage("\x1b_dev3nt;not json\x1b\\payload")).toBeNull();
		expect(decodeNativeStreamMessage(encodeNativeStreamMessage({ t: "o", v: 99, seq: 1 }))).toBeNull();
		expect(decodeNativeStreamMessage(encodeNativeStreamMessage({ t: "o", v: 1 } as never))).toBeNull();
	});
});

