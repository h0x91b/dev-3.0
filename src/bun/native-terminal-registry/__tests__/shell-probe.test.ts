import { describe, expect, it } from "vitest";
import { cmdArgvProbeBatch } from "../shell-probe";

const args = ["argument with spaces", 'quote"value', "meta & | < > ^ ! % ( ) ;", "plain-tail"];

describe("Windows interactive shell argv probes", () => {
	it("keeps cmd quoting balanced around embedded quotes and metacharacters", () => {
		expect(cmdArgvProbeBatch(args)).toBe(
			String.raw`@echo off
setlocal DisableDelayedExpansion
"%DEV3_BUN_EXE%" "%DEV3_ARG_PROBE%" "argument with spaces" "quote"\^""value" "meta & | < > ^ ! %% ( ) ;" "plain-tail"
endlocal
`.replaceAll("\n", "\r\n"),
		);
	});
});
