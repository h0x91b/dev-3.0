/**
 * What one whole release consists of, and whether a set of built files is exactly that.
 *
 * Both channels publish all platforms or nothing, from one commit. The file names are the ones
 * installed clients already ask for: they are derived the way electrobun's Updater derives them.
 */

import { CANARY_PLATFORMS } from "./canary-publish";
import { coreVersion, type UpdateChannel } from "./update-channel";
import { isNewerVersion } from "./version";
import { windowsInstallerName } from "./windows-names";

export const APP_NAME = "dev-3.0";

/** Prose the Windows build renders from its launch proof; archived with a stable release, never listed as a download. */
export const WINDOWS_NOTES_FILE = "windows-release-notes.md";

export interface PlatformFiles {
	platform: string;
	os: string;
	arch: string;
	/** The update manifest: the only file clients discover a build through. */
	manifest: string;
	/** The archive that manifest promises, overwritten in place at the feed root. */
	payload: string;
	/** `version.json` inside the payload. */
	versionJson: string;
	/** Everything else people download. */
	downloads: string[];
}

export function appFileName(channel: UpdateChannel): string {
	return channel === "stable" ? APP_NAME : `${APP_NAME}-${channel}`;
}

export function releaseFiles(channel: UpdateChannel): PlatformFiles[] {
	const app = appFileName(channel);
	return CANARY_PLATFORMS.map(({ os, arch }) => {
		const platform = `${os}-${arch}`;
		const prefix = `${channel}-${platform}`;
		const cli = `dev3-cli-${platform}.tar.gz`;
		return {
			platform,
			os,
			arch,
			manifest: `${prefix}-update.json`,
			payload: `${prefix}-${app}${os === "macos" ? ".app" : ""}.tar.zst`,
			versionJson: os === "macos" ? `${app}.app/Contents/Resources/version.json` : `${app}/Resources/version.json`,
			downloads:
				os === "macos"
					? [`${prefix}-${APP_NAME}.dmg`, cli]
					: os === "linux"
						? [`${prefix}-${app}Setup.tar.gz`, cli]
						: [windowsInstallerName(channel), `${prefix}-${app}.zip`],
		};
	});
}

/** Every file a release of this channel must contain, no more and no fewer. */
export function expectedFiles(channel: UpdateChannel): string[] {
	const files = releaseFiles(channel).flatMap((p) => [p.payload, ...p.downloads, p.manifest]);
	return channel === "stable" ? [...files, WINDOWS_NOTES_FILE] : files;
}

export interface FeedManifest {
	version: string;
	hash: string;
	os?: string;
	arch?: string;
	sha?: string;
	buildOrder?: number;
}

export interface BundleIdentity {
	version?: string;
	hash?: string;
	channel?: string;
}

export interface ReleaseIdentity {
	sha: string;
	/** As published: `1.68.0`, or `1.68.0+canary.<sha>`. */
	version: string;
	buildOrder: number;
}

/** Lists every reason the files are not one whole release; empty means they are. */
export function findSetProblems(input: {
	channel: UpdateChannel;
	sha: string;
	/** `v1.68.0` when publishing stable; null for Canary and dry runs, which have no version tag. */
	tag: string | null;
	files: Map<string, number>;
	manifests: Map<string, FeedManifest>;
	bundles: Map<string, BundleIdentity>;
}): string[] {
	const { channel, sha, tag, files, manifests, bundles } = input;
	const problems: string[] = [];
	const expected = expectedFiles(channel);
	for (const name of expected) {
		if (!files.has(name)) problems.push(`${name} is missing`);
		else if (!files.get(name)) problems.push(`${name} is empty`);
	}
	for (const name of files.keys()) {
		if (!expected.includes(name)) problems.push(`${name} belongs to no platform of a ${channel} release`);
	}
	const identities = new Set<string>();
	for (const { platform, os, arch, manifest: name, payload } of releaseFiles(channel)) {
		const manifest = manifests.get(name);
		if (!manifest) continue;
		identities.add(`${manifest.version} #${manifest.buildOrder}`);
		if (manifest.sha !== sha) problems.push(`${name} was built from ${manifest.sha}, not ${sha}`);
		if (manifest.os !== os || manifest.arch !== arch) problems.push(`${name} describes ${manifest.os}-${manifest.arch}, not ${platform}`);
		if (!Number.isInteger(manifest.buildOrder) || (manifest.buildOrder ?? 0) <= 0) problems.push(`${name} has no usable buildOrder`);
		if (tag && `v${manifest.version}` !== tag) problems.push(`${name} says version ${manifest.version}, but the tag is ${tag}`);
		if (channel === "canary" && !manifest.version.endsWith(`+canary.${sha.slice(0, 8)}`)) problems.push(`${name} says version ${manifest.version}, which does not name commit ${sha.slice(0, 8)}`);
		const bundle = bundles.get(payload);
		if (!bundle) continue;
		if (!bundle.hash || bundle.hash !== manifest.hash) problems.push(`${payload} holds build ${bundle.hash}, but its manifest promises ${manifest.hash}`);
		if (bundle.channel !== channel) problems.push(`${payload} was built for channel ${bundle.channel}`);
		if (bundle.version !== coreVersion(manifest.version)) problems.push(`${payload} holds version ${bundle.version}, but its manifest promises ${manifest.version}`);
	}
	if (identities.size > 1) problems.push(`the platforms disagree about the version: ${[...identities].join(", ")}`);
	return problems;
}

export type FeedStanding =
	| { kind: "current-or-older" }
	/** Some platform already serves something newer, so publishing would take it back. */
	| { kind: "superseded"; by: string }
	/** This very version is live from another commit. */
	| { kind: "conflict"; reason: string };

/** Compares a release with what the feed serves now. `live` holds only manifests that exist. */
export function compareWithFeed(channel: UpdateChannel, ours: ReleaseIdentity, live: Map<string, FeedManifest>): FeedStanding {
	for (const [name, manifest] of live) {
		const newer =
			channel === "stable"
				? isNewerVersion(ours.version, manifest.version)
				: (manifest.buildOrder ?? 0) > ours.buildOrder;
		if (newer) return { kind: "superseded", by: `${name} serves ${manifest.version}` };
		if (channel === "stable" && manifest.version === ours.version && manifest.sha !== ours.sha) {
			return { kind: "conflict", reason: `${name} already serves ${manifest.version} from commit ${manifest.sha}, not ${ours.sha}` };
		}
	}
	return { kind: "current-or-older" };
}
