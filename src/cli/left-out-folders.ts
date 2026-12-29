import { spawnSync } from "node:child_process";
import { leftOutFoldersNotice } from "../shared/left-out-folders";

/** {@link leftOutFoldersNotice} for the folder a CLI command runs in; null when git cannot say. */
export function leftOutFoldersHere(cwd = process.cwd()): Promise<string | null> {
	return leftOutFoldersNotice(async (args) => {
		const result = spawnSync("git", ["-c", "core.quotepath=false", ...args], { cwd, encoding: "utf-8", timeout: 5000 });
		return result.status === 0 ? result.stdout : null;
	});
}
