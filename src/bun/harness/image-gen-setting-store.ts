/**
 * The image generation setting (`shared/image-gen.ts`), in a file of its own: an older dev3 drops keys it does not know from
 * `settings.json`, and the user's "off" would come back as the default "on".
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type HarnessImageGenSetting, parseImageGenSetting } from "../../shared/image-gen";
import { withFileLock } from "../file-lock";

export const imageGenSettingFile = (dev3Home: string): string => join(dev3Home, "harness-image-gen.json");

/** Undefined when nothing was ever chosen. A file that is there but unreadable is off: it may have said so. */
export function readImageGenSetting(file: string): HarnessImageGenSetting | undefined {
	if (!existsSync(file)) return undefined;
	try {
		return parseImageGenSetting(JSON.parse(readFileSync(file, "utf8")));
	} catch {
		return { enabled: false };
	}
}

/** Runs `change` on what is stored while no other dev3 may write it; null leaves it as it is. */
export async function changeImageGenSetting(file: string, change: (current: HarnessImageGenSetting | undefined) => HarnessImageGenSetting | null): Promise<void> {
	mkdirSync(dirname(file), { recursive: true });
	await withFileLock(file, async () => {
		const next = change(readImageGenSetting(file));
		if (!next) return;
		const temp = `${file}.${randomUUID()}.tmp`;
		try {
			writeFileSync(temp, JSON.stringify(next, null, 2), { mode: 0o600 });
			renameSync(temp, file);
		} catch (error) {
			rmSync(temp, { force: true });
			throw error;
		}
	});
}
