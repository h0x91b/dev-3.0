import { describe, expect, it } from "vitest";

import { scanHumanTerminalInput } from "../../shared/human-terminal-input";

const SHIFT_ENTER = "\x1b\r";

describe("scanHumanTerminalInput — is that a submit?", () => {
	it("reads a plain Enter as a submit, including the one ending a multi-line prompt or following a paste", () => {
		expect(scanHumanTerminalInput("\r").submitted).toBe(true);
		expect(scanHumanTerminalInput("fix the test\r").submitted).toBe(true);
		expect(scanHumanTerminalInput(`one${SHIFT_ENTER}two\r`).submitted).toBe(true);
		expect(scanHumanTerminalInput(`\x1b[200~pasted\r\x1b[201~\r`).submitted).toBe(true);
	});

	it("carries an unfinished paste across chunks, so its content is never a submit", () => {
		const first = scanHumanTerminalInput("\x1b[200~line one\r");
		expect(first).toEqual({ submitted: false, typed: true, inPaste: true });
		const second = scanHumanTerminalInput("line two\r\x1b[201~", first.inPaste);
		expect(second).toEqual({ submitted: false, typed: true, inPaste: false });
		// And the very next Enter, outside the paste, is his own again.
		expect(scanHumanTerminalInput("\r", second.inPaste).submitted).toBe(true);
	});
});

