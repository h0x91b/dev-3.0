/**
 * The dev-server pane's wrapper script, per dialect (Seq 1546).
 *
 * POSIX is pinned as literal text: macOS and Linux users must keep the wrapper
 * they have. Three lines DID move, deliberately, and they are pinned in their new
 * form because reproducing the old spelling would have meant inventing dialect
 * members that duplicate `print` and `readKey`:
 *   `echo ""` + `echo "…$EXIT_CODE…"`  →  one `printf '\n…%s…\n' "$EXIT_CODE"`
 *   `read -n 1 -s`                     →  the shell-portable read (identical under
 *                                         bash, which is what launches this file)
 * Nothing else changes, and the pane prints the same characters as before.
 *
 * Windows is asserted by PROPERTY — there is no previous text to match, and the
 * properties chosen are the ones whose absence is silent rather than loud.
 */
import { describe, it, expect, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildDevServerScript } from "../dev-server-script";

const realPlatform = process.platform;
const realSystemRoot = process.env.SystemRoot;

function asPlatform(platform: NodeJS.Platform): void {
	Object.defineProperty(process, "platform", { value: platform, configurable: true });
	if (platform === "win32") process.env.SystemRoot ??= "C:\\Windows";
}

afterEach(() => {
	Object.defineProperty(process, "platform", { value: realPlatform, configurable: true });
	if (realSystemRoot === undefined) delete process.env.SystemRoot;
	else process.env.SystemRoot = realSystemRoot;
});

describe("dev-server exit-code marker line", () => {
	it.skipIf(process.platform === "win32")("writes the code of a failing script and nothing for a clean one, under the real shell", () => {
		asPlatform("darwin");
		const dir = mkdtempSync(join(tmpdir(), "dev3-script-exit-"));
		try {
			for (const [command, code] of [["true", null], ["sh -c 'exit 3'", "3"]]) {
				const marker = join(dir, `m-${code}.exit`);
				const file = join(dir, "run.sh");
				writeFileSync(file, buildDevServerScript({ devScript: command!, envGroups: [], exitCodePath: marker }));
				// Pipe stdin so the failure branch's key wait returns at end of input.
				execFileSync("/bin/bash", [file], { input: "x", stdio: ["pipe", "ignore", "ignore"] });
				if (code === null) expect(existsSync(marker)).toBe(false);
				else expect(readFileSync(marker, "utf8")).toBe(code);
			}
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("dev-server script args", () => {
	// Runs the generated file under the real shell: hostile args must arrive as
	// literal arguments, never as syntax, and args survive a trailing comment.
	it.skipIf(process.platform === "win32")("passes hostile args as literal text, past a trailing comment, under the real shell", () => {
		asPlatform("darwin");
		const dir = mkdtempSync(join(tmpdir(), "dev3-script-args-"));
		const run = (devScript: string, args: string[]) => {
			const file = join(dir, "run.sh");
			writeFileSync(file, buildDevServerScript({ devScript, envGroups: [], scriptArgs: args }));
			return execFileSync("/bin/sh", [file], { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] }).split("\n").slice(0, -1);
		};
		try {
			const args = ["a b", "it's", `x; touch ${dir}/pwned`, `$(touch ${dir}/pwned2)`];
			expect(run("printf '%s\\n'", args)).toEqual(args);
			expect(existsSync(join(dir, "pwned"))).toBe(false);
			expect(existsSync(join(dir, "pwned2"))).toBe(false);
			expect(run("printf '%s\\n' # api", ["a b", "c"])).toEqual(["a b", "c"]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

