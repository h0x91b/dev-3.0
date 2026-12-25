import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeCursorHooks } from "../cursor-hooks";

const POSIX = { cli: "~/.dev3.0/bin/dev3", posixShell: true };
const POSIX_COMMAND = "if [ -x ~/.dev3.0/bin/dev3 ]; then ~/.dev3.0/bin/dev3 hook cursor-usage; fi";
const posixStatus = (event: string) => ({
	command: `if [ -n "$DEV3_TASK_ID" ] && [ -x ~/.dev3.0/bin/dev3 ]; then ~/.dev3.0/bin/dev3 hook cursor ${event}; else printf '{}'; fi`,
	timeout: 10,
});

describe("Cursor status and accounting hook installation", () => {
	let root: string;
	let userHome: string;
	let hooksPath: string;
	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "dev3-cursor-hooks-"));
		userHome = join(root, "user");
		mkdirSync(userHome);
		hooksPath = join(userHome, ".cursor", "hooks.json");
	});
	afterEach(() => { rmSync(root, { recursive: true, force: true }); });

	function writeConfig(content: unknown): string {
		mkdirSync(join(userHome, ".cursor"), { recursive: true });
		const text = typeof content === "string" ? content : JSON.stringify(content);
		writeFileSync(hooksPath, text);
		return text;
	}

	it("preserves user settings and other hooks on the same events", async () => {
		const custom = { command: "./audit.sh", timeout: 10, matcher: "Stop" };
		writeConfig({ version: 1, setting: { enabled: true }, hooks: {
			stop: [custom], beforeShellExecution: [custom], beforeSubmitPrompt: [custom], postToolUse: [custom],
		} });
		await writeCursorHooks(userHome, POSIX);
		expect(JSON.parse(readFileSync(hooksPath, "utf8"))).toMatchObject({
			setting: { enabled: true }, hooks: {
				stop: [custom, posixStatus("stop"), { command: POSIX_COMMAND }],
				beforeShellExecution: [custom],
				beforeSubmitPrompt: [custom, posixStatus("beforeSubmitPrompt")],
				postToolUse: [custom, posixStatus("postToolUse")],
			},
		});
	});

	it("does not write through a hook file or a Cursor directory linked outside the user's home", async () => {
		const outside = join(root, "shared-hooks.json");
		writeFileSync(outside, "{}");
		mkdirSync(join(userHome, ".cursor"));
		symlinkSync(outside, hooksPath, "file");
		const result = await writeCursorHooks(userHome, POSIX);
		expect([result.reason, readFileSync(outside, "utf8")]).toEqual(["symlink", "{}"]);

		rmSync(join(userHome, ".cursor"), { recursive: true });
		const outsideDir = join(root, "shared-cursor");
		mkdirSync(outsideDir);
		symlinkSync(outsideDir, join(userHome, ".cursor"), process.platform === "win32" ? "junction" : "dir");
		expect((await writeCursorHooks(userHome, POSIX)).reason).toBe("symlink");
	});
});
