/** Import this right after `own-home`: ends the program before it logs or starts anything when its dev3 home or its log is not inside its work folder, or that folder is no temporary one. */
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { sep } from "node:path";
import { getLogPath } from "../../../logger";
import { DEV3_HOME } from "../../../paths";

const workDir = process.argv[2];
const inside = (path: string, folder: string) => path === folder || path.startsWith(`${folder}${sep}`);
const temporary = [tmpdir(), "/tmp"].flatMap((dir) => {
	try {
		return [realpathSync(dir)];
	} catch {
		return [];
	}
});
if (!temporary.some((dir) => inside(realpathSync(workDir), dir)) || ![DEV3_HOME, getLogPath()].every((path) => inside(path, workDir))) {
	console.error(`Refused: ${workDir} must be a temporary folder that holds this program's dev3 home and log.`);
	process.exit(1);
}
