/**
 * The generated git-operation pane scripts, per dialect (Seq 1547).
 *
 * Two jobs, and they are opposites:
 *  - POSIX is pinned as literal text. macOS and Linux users must see byte-for-byte
 *    what the hand-written bash produced in behaviour; a diff here is a change to
 *    every push and merge pane in the field.
 *  - Windows is asserted by PROPERTY, because there is no previous text to match.
 *    The properties are the ones whose absence is silent: no POSIX shell path, no
 *    `>` redirection of the verdict file, and a cleared `$LASTEXITCODE`.
 *
 * The verdict file is checked hardest on purpose. `>` in Windows PowerShell 5.1
 * writes UTF-16LE with a BOM, so a redirected verdict reads back as mojibake and
 * `monitorGitPane` reports every operation as failed — a defect that a macOS run
 * cannot see and that looks exactly like "the pane opened fine".
 */
import { describe, it, expect, afterEach } from "vitest";
import {
	buildGitOpScript,
	mergeGitOpSpec,
	pushGitOpSpec,
} from "../git-op-script";
import { generatedScriptName } from "../rpc-handlers/shared-pure";

const realPlatform = process.platform;
const realSystemRoot = process.env.SystemRoot;

function asPlatform(platform: NodeJS.Platform): void {
	Object.defineProperty(process, "platform", { value: platform, configurable: true });
	// %SystemRoot% is where the PowerShell 5.1 path comes from; a real Windows
	// session always has it, a simulated one has to supply it.
	if (platform === "win32") process.env.SystemRoot ??= "C:\\Windows";
}

afterEach(() => {
	Object.defineProperty(process, "platform", { value: realPlatform, configurable: true });
	if (realSystemRoot === undefined) delete process.env.SystemRoot;
	else process.env.SystemRoot = realSystemRoot;
});

const EXIT = "/tmp/dev3-T-git-rebase.sh.exit";

const POSIX_PUSH = [
	"#!/bin/bash",
	"printf '\\033[2m$ %s\\033[0m\\n' 'git push -u origin HEAD'",
	"'git' 'push' '-u' 'origin' 'HEAD'",
	"__DEV3_EC0=$?",
	"if [ $__DEV3_EC0 -ne 0 ]; then",
	"  printf '%s' \"$__DEV3_EC0\" > '/tmp/dev3-T-git-rebase.sh.exit'",
	"  printf '\\n\\033[1;31m✗ Push failed (exit %s)\\033[0m\\n' \"$__DEV3_EC0\"",
	"  printf '%s\\n' 'If git refused this as non-fast-forward, the branch was rebased after being pushed.'",
	"  printf '%s\\n' 'Refresh the branch status and use Force push, which leases against origin.'",
	"  printf '\\nPress any key to close this pane.\\n'",
	"  if [ -n \"$ZSH_VERSION\" ]; then read -k 1 -s; elif [ -n \"$BASH_VERSION\" ]; then read -n 1 -s; else read -r _dev3_key; fi",
	"  exit $__DEV3_EC0",
	"fi",
	"printf '%s' \"$__DEV3_EC0\" > '/tmp/dev3-T-git-rebase.sh.exit'",
	"printf '\\n\\033[1;32m✓ Push complete\\033[0m\\n'",
	"sleep 2",
].join("\n") + "\n";

describe("POSIX git-op scripts (pinned)", () => {
	it("renders the push script exactly — plain, never forced, when no lease is supplied", () => {
		asPlatform("darwin");
		expect(buildGitOpScript(pushGitOpSpec({ exitFilePath: EXIT }))).toBe(POSIX_PUSH);
	});

	/**
	 * The lease value must be an EXPLICIT sha. A bare `--force-with-lease` leases
	 * against the remote-tracking ref on disk: it errors out when the branch has no
	 * upstream, and silently overwrites an unfetched push when that ref is stale.
	 */
	it("spells the force-with-lease value out as <branch>:<sha>", () => {
		asPlatform("darwin");
		const script = buildGitOpScript(pushGitOpSpec({
			exitFilePath: EXIT,
			lease: { branch: "feat/x", expectSha: "0123456789abcdef" },
		}));
		expect(script).toContain("'--force-with-lease=feat/x:0123456789abcdef'");
		// The bare form must never appear — it is the failure this exists to prevent.
		expect(script).not.toMatch(/'--force-with-lease'/);
		expect(script).not.toContain("--force '");
		expect(script).not.toMatch(/'-f'/);
		expect(script).toContain("Force push failed");
		expect(script).toContain("✓ Force push complete");
	});

	it("passes the merge subject as a file, never as an argument", () => {
		asPlatform("darwin");
		const script = buildGitOpScript(mergeGitOpSpec({
			exitFilePath: EXIT,
			checkoutCommand: ["git", "checkout", "--track", "-b", "main", "origin/main"],
			baseBranch: "main",
			branchForMerge: "feat/x",
			messagePath: "/tmp/dev3-T-git-merge-message.txt",
		}));
		expect(script).toContain("'git' 'checkout' '--track' '-b' 'main' 'origin/main'");
		expect(script).toContain("'git' 'merge' '--squash' 'feat/x'");
		expect(script).toContain("'git' 'commit' '-F' '/tmp/dev3-T-git-merge-message.txt'");
		expect(script).not.toContain("commit' '-m");
	});

	it("omits the checkout step when already on the base branch, and stays local without pushBase", () => {
		asPlatform("darwin");
		const script = buildGitOpScript(mergeGitOpSpec({
			exitFilePath: EXIT,
			checkoutCommand: null,
			baseBranch: "main",
			branchForMerge: "feat/x",
			messagePath: "/tmp/m.txt",
		}));
		// The COMMAND, not the word: guidance text may legitimately mention it.
		expect(script).not.toContain("'checkout'");
		// Without pushBase the merge stays local.
		expect(script).not.toContain("'push'");
		expect(script).toContain("✓ Merge complete");
	});

	/**
	 * A merge that stops at the local base branch is a half-landing: with a remote,
	 * `origin/<base>` never hears about the squash and nothing says the local base
	 * is ahead. `pushBase` is the second half, and it must be the LAST (gating)
	 * step so its exit code is the operation's verdict.
	 */
	it("pushes the base branch last when pushBase is set", () => {
		asPlatform("darwin");
		const script = buildGitOpScript(mergeGitOpSpec({
			exitFilePath: EXIT,
			checkoutCommand: null,
			baseBranch: "main",
			branchForMerge: "feat/x",
			messagePath: "/tmp/m.txt",
			pushBase: true,
		}));
		expect(script).toContain("'git' 'push' 'origin' 'main'");
		expect(script).toContain("Merged and pushed to origin/main");
		expect(script.indexOf("'git' 'commit'")).toBeLessThan(script.indexOf("'git' 'push'"));
		// The push is the verdict step, so its failure must exit rather than warn.
		expect(script).toMatch(/Push failed[\s\S]*?exit \$__DEV3_EC/);
	});
});

describe("Windows git-op scripts", () => {
	const scripts = () => {
		asPlatform("win32");
		const exitFile = "C:/Temp/dev3-T-git-push.ps1.exit";
		return {
			push: buildGitOpScript(pushGitOpSpec({ exitFilePath: exitFile })),
			merge: buildGitOpScript(mergeGitOpSpec({
				exitFilePath: exitFile,
				checkoutCommand: ["git", "checkout", "main"],
				baseBranch: "main",
				branchForMerge: "feat/x",
				messagePath: "C:/Temp/dev3-T-git-merge-message.txt",
			})),
			exitFile,
		};
	};

	it("contains no bash whatsoever and clears $LASTEXITCODE before every command it judges", () => {
		const { push, merge } = scripts();
		for (const [name, script] of Object.entries({ push, merge })) {
			expect(script, name).not.toContain("#!/bin/bash");
			expect(script, name).not.toContain("read -n 1 -s");
			expect(script, name).not.toMatch(/\bprintf '/);
			expect(script, name).not.toMatch(/=\$\?/);
			const runs = script.match(/^\$global:LASTEXITCODE = \$null; & /gm) ?? [];
			const captures = script.match(/^\$__DEV3_EC\d+ = /gm) ?? [];
			// A stale exit code from the PREVIOUS command is what turns "git could
			// not even launch" into a reported success.
			expect(runs.length, name).toBe(captures.length);
			expect(runs.length, name).toBeGreaterThan(0);
		}
	});

	it("writes the verdict with an explicit ASCII write, never a redirection, and never blocks on redirected input", () => {
		const { push, exitFile } = scripts();
		expect(push).toContain(`[System.IO.File]::WriteAllText('${exitFile}', [string]$__DEV3_EC0)`);
		// `>` here is UTF-16LE with a BOM in PowerShell 5.1: monitorGitPane would
		// read mojibake and call every operation a failure.
		expect(push).not.toContain(`> '${exitFile}'`);
		expect(push).not.toMatch(/>\s*["']?C:/);
		// It never blocks on a keypress when console input is redirected.
		expect(push).toContain("[Console]::IsInputRedirected");
	});

	it("names the wrapper .ps1 so the launch and the file agree", () => {
		asPlatform("win32");
		expect(generatedScriptName("git-rebase")).toBe("git-rebase.ps1");
		asPlatform("darwin");
		expect(generatedScriptName("git-rebase")).toBe("git-rebase.sh");
	});
});

describe("buildGitOpScript", () => {
	it("refuses a script with no step to produce a verdict", () => {
		asPlatform("darwin");
		expect(() => buildGitOpScript({
			exitFilePath: EXIT,
			successMessage: "Done",
			successHoldSeconds: 1,
			steps: [],
		})).toThrow(/needs a step/);
	});
});
