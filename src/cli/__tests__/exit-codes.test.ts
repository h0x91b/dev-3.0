import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import * as exitCodes from "../../shared/cli-exit-codes";
import { CLI_EXIT_CODE_DEFINITIONS } from "../../shared/cli-exit-codes";

const DOC_PATH = resolve(import.meta.dirname, "../../../docs/cli-exit-codes.md");

describe("CLI exit code registry", () => {
	it("uses unique non-zero exit codes", () => {
		const nonZeroCodes = CLI_EXIT_CODE_DEFINITIONS
			.map((def) => def.code)
			.filter((code) => code !== 0);

		expect(new Set(nonZeroCodes).size).toBe(nonZeroCodes.length);
	});

	// A constant nobody registered is invisible: it reaches users but appears in
	// neither the docs nor the uniqueness check above.
	it("registers every exported exit-code constant", () => {
		const exported = Object.keys(exitCodes).filter((name) => name.startsWith("CLI_EXIT_CODE_") && name !== "CLI_EXIT_CODE_DEFINITIONS");
		const registered = CLI_EXIT_CODE_DEFINITIONS.map((def) => def.constant as string);

		expect(exported.filter((name) => !registered.includes(name))).toEqual([]);
	});

	it("keeps an incomplete doctor prune on 12, which scripts read", () => {
		expect(exitCodes.CLI_EXIT_CODE_PRUNE_INCOMPLETE).toBe(12);
	});

	it("gives a half-removed worktree its own code", () => {
		expect(exitCodes.CLI_EXIT_CODE_WORKTREE_HALF_REMOVED).toBe(48);
	});

	it("gives a refused project setting its own codes", () => {
		expect(exitCodes.CLI_EXIT_CODE_PROJECT_SETTING_FORBIDDEN).toBe(49);
		expect(exitCodes.CLI_EXIT_CODE_PROJECT_SETTING_UNAVAILABLE).toBe(50);
	});

	it("gives a refused agent exit its own codes", () => {
		expect(exitCodes.CLI_EXIT_CODE_AGENT_EXIT_MAIN_AGENT).toBe(51);
		expect(exitCodes.CLI_EXIT_CODE_AGENT_EXIT_NOT_EXTRA).toBe(52);
	});

	it("gives a command refused inside the Codex sandbox its own code", () => {
		expect(exitCodes.CLI_EXIT_CODE_CODEX_SANDBOX_APPROVAL_REQUIRED).toBe(53);
	});

	it("gives a command naming a hidden harness task its own code", () => {
		expect(exitCodes.CLI_EXIT_CODE_HARNESS_TASK_HIDDEN).toBe(54);
		expect(exitCodes.CLI_EXIT_CODE_BULK_PARTIAL_FAILURE).toBe(56);
	});

	it("gives an oversized artifact its own code", () => {
		expect(exitCodes.CLI_EXIT_CODE_ARTIFACT_TOO_LARGE).toBe(55);
	});

	it("gives a refused main-agent promotion its own code", () => {
		expect(exitCodes.CLI_EXIT_CODE_AGENT_PROMOTE_REFUSED).toBe(57);
		expect(exitCodes.CLI_EXIT_CODE_USER_PROFILE_READ_ONLY).toBe(60);
		expect(exitCodes.CLI_EXIT_CODE_USER_PROFILE_REFUSED).toBe(61);
		expect(exitCodes.CLI_EXIT_CODE_GLOBAL_SETTING_FORBIDDEN).toBe(62);
		expect(exitCodes.CLI_EXIT_CODE_COMPLETION_TOO_EARLY).toBe(63);
	});

	it("tells a broken extension from one nobody has looked at", () => {
		expect(exitCodes.CLI_EXIT_CODE_EXTENSION_PROBLEM).toBe(58);
		expect(exitCodes.CLI_EXIT_CODE_EXTENSION_WAIT_TIMEOUT).toBe(59);
	});

	it("documents every registered exit code in docs/cli-exit-codes.md", () => {
		const doc = readFileSync(DOC_PATH, "utf-8");

		for (const def of CLI_EXIT_CODE_DEFINITIONS) {
			expect(doc).toContain(`\`${def.code}\``);
			expect(doc).toContain(`\`${def.constant}\``);
		}
	});
});
