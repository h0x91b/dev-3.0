import { describe, expect, it } from "vitest";

import { decodeTerminalBackend, encodeTerminalBackend, TERMINAL_BACKEND_FIELD, type TerminalBackendDecodeSuccess } from "../../shared/terminal-backend-identity";
import { COMPAT_CASES, LEGACY_RECORD_NO_FIELD } from "../../shared/terminal-backend-identity/fixtures";

function decodeOrThrow(source: unknown): TerminalBackendDecodeSuccess {
	const result = decodeTerminalBackend(source);
	if (!result.ok) throw new Error(`expected a successful decode, got ${result.code}`);
	return result;
}

describe("decodeTerminalBackend — legacy default", () => {
	it("never selects native for any input without an explicit native field", () => {
		for (const { input, expected } of COMPAT_CASES) {
			const isExplicitNative = expected.ok && expected.present && expected.backend === "native";
			if (isExplicitNative) continue;
			const result = decodeTerminalBackend(input);
			if (result.ok) expect(result.backend).not.toBe("native");
		}
	});
});

describe("legacy re-encode never backfills", () => {
	it("does not add a backend field to an untouched legacy record", () => {
		const decoded = decodeOrThrow(LEGACY_RECORD_NO_FIELD);
		const encoded = encodeTerminalBackend(LEGACY_RECORD_NO_FIELD, decoded);

		expect(encoded).not.toHaveProperty(TERMINAL_BACKEND_FIELD);
		expect(encoded).toEqual(LEGACY_RECORD_NO_FIELD);
		expect(JSON.stringify(encoded)).not.toContain("tmux"); // effective tmux is never written out
	});
});

