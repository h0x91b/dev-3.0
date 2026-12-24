import { existsSync } from "node:fs";
import { join } from "node:path";

export interface LintCompiler {
	name: "native" | "classic";
	command: string[];
}

/** More checkers finish barely sooner and cost more CPU and memory: the box is shared. */
const NATIVE_CHECKERS = "2";

/**
 * Locally the native compiler, which reports the same errors for a fraction of the CPU.
 * CI is the final judge and keeps the classic one; so does a tree without the native binary.
 */
export function pickLintCompiler(
	root: string,
	env: NodeJS.ProcessEnv = process.env,
	platform: string = process.platform,
	arch: string = process.arch,
	nodePath: string = process.execPath,
): LintCompiler {
	const binary = join(root, "node_modules/@typescript", `typescript-${platform}-${arch}`, "lib", platform === "win32" ? "tsc.exe" : "tsc");
	if (!env.CI && existsSync(binary)) return { name: "native", command: [binary, "--checkers", NATIVE_CHECKERS] };
	return { name: "classic", command: [nodePath, join(root, "node_modules/typescript/bin/tsc")] };
}
