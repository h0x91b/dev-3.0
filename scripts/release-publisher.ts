/**
 * Publishes one whole release, in an order that is safe to stop anywhere and run again.
 *
 * Nothing here talks to the network itself: every remote is a `ReleaseRemotes` member, so the tests
 * can stop the publisher after each single write. The order and its reasons are in
 * decisions/2026/12/24/publish-a-release-only-when-every-platform-is-ready.md.
 */

import { createHash } from "node:crypto";
import { copyFileSync, createReadStream, linkSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { FeedProbe } from "../src/shared/canary-publish";
import { RELEASE_BASE_URL } from "../src/shared/release-feed";
import {
	compareWithFeed,
	expectedFiles,
	findSetProblems,
	releaseFiles,
	WINDOWS_NOTES_FILE,
	type BundleIdentity,
	type FeedManifest,
	type ReleaseIdentity,
} from "../src/shared/release-set";
import type { UpdateChannel } from "../src/shared/update-channel";
import { renderCask, renderFormula } from "./homebrew-tap";

/** Written last into a stable archive. Once it exists, the release IS the archived bytes. */
export const RECORD_FILE = "release.json";

export interface ReleaseRecord extends ReleaseIdentity {
	tag: string;
	/** sha256 per file. */
	files: Record<string, string>;
}

export interface GithubRelease {
	draft: boolean;
	/** Asset name → `sha256:<hex>`. */
	assets: Record<string, string>;
}

export interface ReleaseRemotes {
	/** Reads one object below the feed root. */
	read(key: string): Promise<FeedProbe>;
	/** Copies files into `prefix` ("" is the feed root), overwriting. */
	upload(dir: string, names: string[], prefix: string): Promise<void>;
	download(prefix: string, names: string[], dir: string): Promise<void>;
	/** `version.json` out of an update archive; reading it decompresses the whole archive. */
	readBundle(archive: string, versionJson: string): Promise<BundleIdentity>;
	/** Throws when a downloadable archive is damaged. */
	checkArchive(path: string): Promise<void>;
	getRelease(tag: string): Promise<GithubRelease | null>;
	createDraft(tag: string, notes: string): Promise<void>;
	uploadAsset(tag: string, path: string): Promise<void>;
	publishRelease(tag: string, notes: string): Promise<void>;
	/** Commits the files to the Homebrew tap as one change; does nothing when they are already there. */
	updateTap(files: Record<string, string>, message: string): Promise<void>;
	/** Refreshes the rolling Canary page from the files in `dir`. */
	refreshCanaryPage(dir: string): Promise<void>;
	log(message: string): void;
}

export interface ReleaseRequest {
	channel: UpdateChannel;
	/** Directory of the archive: `v1.68.0` for stable, the full commit for Canary. */
	tag: string;
	sha: string;
}

export class ReleaseError extends Error {}

export async function sha256(path: string): Promise<string> {
	const hash = createHash("sha256");
	for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
	return hash.digest("hex");
}

const readManifest = (dir: string, name: string) => JSON.parse(readFileSync(join(dir, name), "utf8")) as FeedManifest;

async function hashFiles(dir: string, names: string[]): Promise<Record<string, string>> {
	return Object.fromEntries(await Promise.all(names.map(async (name) => [name, await sha256(join(dir, name))] as const)));
}

/** Fails unless `dir` holds exactly one whole, intact release. */
export async function verifySet(request: ReleaseRequest, dir: string, remotes: ReleaseRemotes, dryRun: boolean): Promise<ReleaseIdentity> {
	const files = new Map(readdirSync(dir).map((name) => [name, statSync(join(dir, name)).size]));
	const platforms = releaseFiles(request.channel).filter((p) => files.get(p.manifest));
	const manifests = new Map(platforms.map((p) => [p.manifest, readManifest(dir, p.manifest)]));
	const damaged: string[] = [];
	const intact = async <T>(name: string, check: () => Promise<T>): Promise<T | undefined> => {
		if (!files.get(name)) return undefined;
		try {
			return await check();
		} catch (error) {
			damaged.push(`${name} is damaged: ${error instanceof Error ? error.message : String(error)}`);
			return undefined;
		}
	};
	const bundles = new Map<string, BundleIdentity>();
	await Promise.all(
		platforms.flatMap((p) => [
			intact(p.payload, async () => void bundles.set(p.payload, await remotes.readBundle(join(dir, p.payload), p.versionJson))),
			...p.downloads.map((name) => intact(name, () => remotes.checkArchive(join(dir, name)))),
		]),
	);
	const tag = request.channel === "stable" && !dryRun ? request.tag : null;
	const problems = [...damaged, ...findSetProblems({ channel: request.channel, sha: request.sha, tag, files, manifests, bundles })];
	if (problems.length > 0) throw new ReleaseError(`this is not one whole ${request.channel} release:\n- ${problems.join("\n- ")}`);
	const first = manifests.values().next().value as Required<FeedManifest>;
	return { sha: request.sha, version: first.version, buildOrder: first.buildOrder };
}

async function readLive(channel: UpdateChannel, remotes: ReleaseRemotes): Promise<Map<string, FeedManifest>> {
	const live = new Map<string, FeedManifest>();
	for (const { manifest } of releaseFiles(channel)) {
		const probe = await remotes.read(manifest);
		if (probe.kind === "undecidable") throw new ReleaseError(`${manifest} could not be read from the feed: ${probe.detail}`);
		if (probe.kind === "present") live.set(manifest, JSON.parse(probe.body) as FeedManifest);
	}
	return live;
}

async function readRecord(tag: string, remotes: ReleaseRemotes): Promise<ReleaseRecord | null> {
	const probe = await remotes.read(`${tag}/${RECORD_FILE}`);
	if (probe.kind === "undecidable") throw new ReleaseError(`the record of ${tag} could not be read: ${probe.detail}`);
	return probe.kind === "present" ? (JSON.parse(probe.body) as ReleaseRecord) : null;
}

export type Preparation = { publish: true; identity: ReleaseIdentity } | { publish: false; reason: string };

/**
 * Verifies the built files and decides whether they may go out. Writes nothing remote.
 *
 * A stable release that already has a record keeps its archived bytes: `dir` is replaced with them,
 * so re-running every job cannot put a second build of the same version next to the first.
 */
export async function prepareRelease(request: ReleaseRequest, dir: string, remotes: ReleaseRemotes, options: { dryRun: boolean }): Promise<Preparation> {
	const identity = await verifySet(request, dir, remotes, options.dryRun);
	remotes.log(`Verified ${expectedFiles(request.channel).length} files: ${identity.version}, build ${identity.buildOrder}, commit ${identity.sha}`);
	if (options.dryRun) return { publish: false, reason: "dry run: the release is whole and nothing was published" };

	const live = await readLive(request.channel, remotes);
	const standing = compareWithFeed(request.channel, identity, live);
	if (standing.kind === "conflict") throw new ReleaseError(standing.reason);
	if (standing.kind === "superseded") {
		const reason = `a newer build is already out (${standing.by}), so ${identity.version} must not replace it`;
		if (request.channel === "stable") throw new ReleaseError(reason);
		return { publish: false, reason };
	}
	if (request.channel === "canary") return { publish: true, identity };

	const record = await readRecord(request.tag, remotes);
	if (!record) {
		const already = [...live].filter(([, manifest]) => manifest.version === identity.version).map(([name]) => name);
		if (already.length > 0) {
			throw new ReleaseError(`${already.join(", ")} already serve ${identity.version}, but its archive has no ${RECORD_FILE}, so its exact files are unknown. Release a new version instead.`);
		}
		return { publish: true, identity };
	}
	if (record.sha !== request.sha || record.version !== identity.version) {
		throw new ReleaseError(`${request.tag} is already archived as ${record.version} from commit ${record.sha}. A tag cannot be reused; release a new version.`);
	}
	const names = Object.keys(record.files);
	const local = await hashFiles(dir, names.filter((name) => expectedFiles("stable").includes(name)));
	if (names.some((name) => local[name] !== record.files[name])) {
		remotes.log(`${request.tag} is already archived; this run finishes it with the archived files, not with the ones it built`);
		rmSync(dir, { recursive: true });
		mkdirSync(dir, { recursive: true });
		await remotes.download(request.tag, names, dir);
		const archived = await hashFiles(dir, names);
		const broken = names.filter((name) => archived[name] !== record.files[name]);
		if (broken.length > 0) throw new ReleaseError(`the archive of ${request.tag} does not match its record: ${broken.join(", ")}`);
		await verifySet(request, dir, remotes, false);
	}
	return { publish: true, identity };
}

function releaseNotes(tag: string, whatsNew: string, windowsNotes: string): string {
	const base = `${RELEASE_BASE_URL}/${tag}`;
	const link = (name: string) => `- [\`${name}\`](${base}/${name})`;
	const all = expectedFiles("stable").filter((name) => name !== WINDOWS_NOTES_FILE);
	return [
		whatsNew.trimEnd(),
		"",
		"## Download",
		"",
		"### macOS (Apple Silicon)",
		link("stable-macos-arm64-dev-3.0.dmg"),
		"",
		"### macOS (Intel)",
		link("stable-macos-x64-dev-3.0.dmg"),
		"",
		windowsNotes.trimEnd(),
		"",
		"### Linux (x64)",
		link("stable-linux-x64-dev-3.0.tar.zst"),
		"",
		"### Linux (arm64)",
		link("stable-linux-arm64-dev-3.0.tar.zst"),
		"",
		"### All artifacts",
		"",
		...all.sort().map(link),
		"",
	].join("\n");
}

/** What the release page carries: files a person opens. The zstd archives are the updater's. */
export function stableAssets(): string[] {
	return releaseFiles("stable").flatMap((p) => p.downloads.filter((name) => !name.includes("Setup")));
}

async function publishGithubRelease(request: ReleaseRequest, dir: string, hashes: Record<string, string>, notes: string, remotes: ReleaseRemotes): Promise<void> {
	let release = await remotes.getRelease(request.tag);
	if (!release) {
		await remotes.createDraft(request.tag, notes);
		release = { draft: true, assets: {} };
	}
	for (const name of stableAssets()) {
		if (release.assets[name] === `sha256:${hashes[name]}`) continue;
		await remotes.uploadAsset(request.tag, join(dir, name));
	}
	await remotes.publishRelease(request.tag, notes);
}

/** Runs only after `prepareRelease` said `publish`, with the same `dir`. Safe to run again after any failure. */
export async function publishRelease(request: ReleaseRequest, identity: ReleaseIdentity, dir: string, whatsNew: string, remotes: ReleaseRemotes): Promise<void> {
	const { channel, tag } = request;
	const platforms = releaseFiles(channel);

	if (channel === "stable") {
		const names = expectedFiles("stable");
		const hashes = await hashFiles(dir, names);
		if (!(await readRecord(tag, remotes))) {
			await remotes.upload(dir, names, tag);
			const record: ReleaseRecord = { tag, ...identity, files: hashes };
			const recordDir = `${dir}-record`;
			mkdirSync(recordDir, { recursive: true });
			writeFileSync(join(recordDir, RECORD_FILE), `${JSON.stringify(record, null, "\t")}\n`);
			await remotes.upload(recordDir, [RECORD_FILE], tag);
			remotes.log(`Archived ${tag}: from here on this release is exactly these files`);
		}
		const notes = releaseNotes(tag, whatsNew, readFileSync(join(dir, WINDOWS_NOTES_FILE), "utf8"));
		await publishGithubRelease(request, dir, hashes, notes, remotes);
		const cli = Object.fromEntries(platforms.filter((p) => p.os !== "win").map((p) => [p.platform, hashes[`dev3-cli-${p.platform}.tar.gz`]]));
		await remotes.updateTap(
			{
				"Casks/dev3.rb": renderCask(identity.version, hashes["stable-macos-arm64-dev-3.0.dmg"]),
				"Formula/dev3.rb": renderFormula(identity.version, `${RELEASE_BASE_URL}/${tag}`, cli),
			},
			`Update dev3 to ${identity.version}`,
		);
	} else {
		// Headless `dev3 update` reads its CLI tarball from the commit directory; nothing else is archived.
		await remotes.upload(dir, platforms.flatMap((p) => p.downloads.filter((name) => name.startsWith("dev3-cli-"))), tag);
		await remotes.refreshCanaryPage(dir);
	}

	// A manifest must never be newer than its archive: a client would install the old build under the
	// new name and be offered it again. So every archive lands before the first manifest.
	await remotes.upload(dir, platforms.map((p) => p.payload), "");
	await remotes.upload(dir, platforms.map((p) => p.manifest), "");
	remotes.log(`Published ${identity.version} on all ${platforms.length} platforms`);
}

/** A directory holding only `names`, hard-linked, so a recursive copy uploads exactly them. */
export function stageFiles(dir: string, names: string[], to: string): void {
	rmSync(to, { recursive: true, force: true });
	mkdirSync(to, { recursive: true });
	for (const name of names) {
		try {
			linkSync(join(dir, name), join(to, name));
		} catch {
			copyFileSync(join(dir, name), join(to, name));
		}
	}
}
