/** Builds one whole set of release files: tiny, but named and cross-referenced like the real ones. */

import { createHash } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appFileName, releaseFiles, WINDOWS_NOTES_FILE } from "../../../shared/release-set";
import { coreVersion, type UpdateChannel } from "../../../shared/update-channel";

export interface ReleaseFixture {
	channel: UpdateChannel;
	version: string;
	sha: string;
	buildOrder: number;
	/** Different per build of one commit: signed builds are never byte-identical. */
	build: string;
}

export const digest = (content: string) => createHash("sha256").update(content).digest("hex");

export function releaseContents(fixture: ReleaseFixture): Record<string, string> {
	const { channel, version, sha, buildOrder, build } = fixture;
	const files: Record<string, string> = {};
	for (const p of releaseFiles(channel)) {
		const hash = digest(`${p.platform} ${version} ${build}`).slice(0, 13);
		files[p.payload] = JSON.stringify({ version: coreVersion(version), hash, channel, name: appFileName(channel) });
		files[p.manifest] = JSON.stringify({ version, hash, os: p.os, arch: p.arch, sha, buildOrder });
		for (const name of p.downloads) files[name] = `${name} ${version} ${build}`;
	}
	if (channel === "stable") files[WINDOWS_NOTES_FILE] = `### Windows (x64)\nunsigned ${version}\n`;
	return files;
}

export function writeRelease(dir: string, fixture: ReleaseFixture): Record<string, string> {
	const files = releaseContents(fixture);
	rmSync(dir, { recursive: true, force: true });
	mkdirSync(dir, { recursive: true });
	for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
	return files;
}
