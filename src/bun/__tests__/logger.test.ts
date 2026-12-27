import { beforeEach, describe, expect, it, vi } from "vitest";

// Capture file writes without touching the real filesystem.
const appendFileSync = vi.fn();
const mkdirSync = vi.fn();
const readdirSync = vi.fn();
const unlinkSync = vi.fn();
vi.mock("node:fs", () => ({
	// The other thread that never gets to finish: the app is gone first.
	appendFile: () => {},
	appendFileSync: (...args: unknown[]) => appendFileSync(...args),
	mkdirSync: (...args: unknown[]) => mkdirSync(...args),
	readdirSync: (...args: unknown[]) => readdirSync(...args),
	unlinkSync: (...args: unknown[]) => unlinkSync(...args),
}));

import { createLogger, getLogPath, setMinLevel, writeLogOffThread, writeLogOnTheSpot } from "../logger";

describe("test-run log isolation (regression: fake ERROR/WARN pollution)", () => {
	// The whole suite runs under vitest (VITEST=true), so the live logger sink
	// must already point away from the real user log. If this ever fails, unit
	// tests are appending synthetic lines to ~/.dev3.0/logs again.
	it("never resolves the live log directory inside the real ~/.dev3.0/logs", () => {
		expect(getLogPath()).not.toContain("/.dev3.0/logs");
	});
});

describe("diagnostic payload safety", () => {
	beforeEach(() => {
		appendFileSync.mockClear();
		readdirSync.mockReset();
		readdirSync.mockReturnValue([]);
		unlinkSync.mockReset();
		setMinLevel("debug");
	});

	it("removes prompt and command payloads while keeping structural fields", () => {
		const promptCanary = "PROMPT_CANARY_private-url-and-injected-instructions";
		const commandCanary = "COMMAND_CANARY_secret-argument";
		const urlCanary = "URL_CANARY_private-query";
		const credentialCanary = "CREDENTIAL_CANARY_private-token";
		const log = createLogger("privacy-test");

		log.info("Agent launch", {
			taskId: "task-structural",
			event: "launchTaskPty",
			durationMs: 42,
			exitCode: 7,
			params: { description: promptCanary },
			tmuxCommand: `claude --prompt ${commandCanary}`,
			installCmd: `brew install ${commandCanary}`,
			command: `claude --prompt ${commandCanary}`,
			url: `https://example.test/?token=${urlCanary}`,
			extraEnv: { API_TOKEN: credentialCanary },
			error: "ENOENT",
			stderr: "useful local failure details",
		});

		const output = appendFileSync.mock.calls.map((call) => String(call[1])).join("\n");
		expect(output).not.toContain(promptCanary);
		expect(output).not.toContain(commandCanary);
		expect(output).not.toContain(urlCanary);
		expect(output).not.toContain(credentialCanary);
		expect(output).toContain("task-structural");
		expect(output).toContain("launchTaskPty");
		expect(output).toContain('"durationMs":42');
		expect(output).toContain('"exitCode":7');
		expect(output).toContain('"executable":"claude"');
		expect(output).toContain('"argumentCount":2');
		expect(output).toContain('"error":"ENOENT"');
		expect(output).toContain('"stderr":"useful local failure details"');
	});
});


it("puts the last lines of a quit on disk before the app is gone, with those still on their way", () => {
	writeLogOffThread();
	const log = createLogger("quit");
	log.info("under way");
	log.info("waiting");
	appendFileSync.mockClear();
	writeLogOnTheSpot();
	log.info("quitting");
	const written = appendFileSync.mock.calls.map((call) => String(call[1])).join("");
	expect(written.match(/under way|waiting|quitting/g)).toEqual(["under way", "waiting", "quitting"]);
});
