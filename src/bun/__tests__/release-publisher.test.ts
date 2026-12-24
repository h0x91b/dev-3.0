/**
 * The publisher may die after ANY single remote write. After each one, no client may be offered a
 * build it cannot download, and running the release again must finish the same release: one version,
 * one GitHub release, one tap commit, identical bytes everywhere.
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { prepareRelease, publishRelease, RECORD_FILE, sha256, stableAssets, type GithubRelease, type ReleaseRemotes, type ReleaseRequest } from "../../../scripts/release-publisher";
import { expectedFiles, releaseFiles, type BundleIdentity, type FeedManifest } from "../../shared/release-set";
import { decideUpdate, type UpdateChannel, type UpdateManifest } from "../../shared/update-channel";
import { isNewerVersion } from "../../shared/version";
import { digest, releaseContents, writeRelease, type ReleaseFixture } from "./helpers/release-fixture";

class Crash extends Error {}

const SHA = "a".repeat(40);
const OLD_SHA = "b".repeat(40);
const stable = (over: Partial<ReleaseFixture> = {}): ReleaseFixture => ({ channel: "stable", version: "1.68.0", sha: SHA, buildOrder: 200, build: "first", ...over });
const canary = (over: Partial<ReleaseFixture> = {}): ReleaseFixture => {
	const sha = over.sha ?? SHA;
	return { channel: "canary", version: `1.67.0+canary.${sha.slice(0, 8)}`, sha, buildOrder: 200, build: "first", ...over };
};
const requestFor = (f: ReleaseFixture): ReleaseRequest => ({ channel: f.channel, sha: f.sha, tag: f.channel === "stable" ? `v${f.version}` : f.sha });

/** S3, GitHub and the tap in memory. Every single object, asset and commit counts as one write. */
class World {
	bucket = new Map<string, string>();
	releases = new Map<string, GithubRelease>();
	tap: Record<string, string> = {};
	tapCommits: string[] = [];
	page: string[] = [];
	writes = 0;
	stopAfter = Number.POSITIVE_INFINITY;
	afterWrite: () => void = () => {};

	private wrote() {
		this.writes++;
		this.afterWrite();
		if (this.writes === this.stopAfter) throw new Crash();
	}

	remotes: ReleaseRemotes = {
		log: () => {},
		read: async (key) => (this.bucket.has(key) ? { kind: "present", body: this.bucket.get(key) as string } : { kind: "absent" }),
		upload: async (dir, names, prefix) => {
			for (const name of names) {
				this.bucket.set(prefix ? `${prefix}/${name}` : name, readFileSync(join(dir, name), "utf8"));
				this.wrote();
			}
		},
		download: async (prefix, names, dir) => {
			for (const name of names) writeFileSync(join(dir, name), this.bucket.get(`${prefix}/${name}`) ?? "");
		},
		readBundle: async (archive) => JSON.parse(readFileSync(archive, "utf8")) as BundleIdentity,
		checkArchive: async (path) => {
			if (readFileSync(path, "utf8").includes("TRUNCATED")) throw new Error("unexpected end of file");
		},
		getRelease: async (tag) => structuredClone(this.releases.get(tag) ?? null),
		createDraft: async (tag) => {
			expect(this.releases.has(tag), "a second release for one tag").toBe(false);
			this.releases.set(tag, { draft: true, assets: {} });
			this.wrote();
		},
		uploadAsset: async (tag, path) => {
			(this.releases.get(tag) as GithubRelease).assets[basename(path)] = `sha256:${await sha256(path)}`;
			this.wrote();
		},
		publishRelease: async (tag) => {
			(this.releases.get(tag) as GithubRelease).draft = false;
			this.wrote();
		},
		updateTap: async (files, message) => {
			if (Object.entries(files).every(([path, content]) => this.tap[path] === content)) return;
			Object.assign(this.tap, files);
			this.tapCommits.push(message);
			this.wrote();
		},
		refreshCanaryPage: async (dir) => {
			this.page = expectedFiles("canary").map((name) => digest(readFileSync(join(dir, name), "utf8")));
			this.wrote();
		},
	};

	json<T>(key: string): T {
		return JSON.parse(this.bucket.get(key) as string) as T;
	}
}

let dir: string;
beforeEach(() => {
	dir = join(mkdtempSync(join(tmpdir(), "dev3-publisher-")), "files");
});
afterEach(() => rmSync(join(dir, ".."), { recursive: true, force: true }));

async function release(world: World, fixture: ReleaseFixture, dryRun = false) {
	writeRelease(dir, fixture);
	const request = requestFor(fixture);
	const ready = await prepareRelease(request, dir, world.remotes, { dryRun });
	if (ready.publish) await publishRelease(request, ready.identity, dir, "## What's new", world.remotes);
	return ready;
}

const seeds = new Map<ReleaseFixture, World>();

/** A world where `fixture` is already out. Published once, copied for every caller. */
async function published(fixture: ReleaseFixture): Promise<World> {
	let seed = seeds.get(fixture);
	if (!seed) {
		seed = new World();
		await release(seed, fixture);
		seeds.set(fixture, seed);
	}
	const world = new World();
	world.bucket = new Map(seed.bucket);
	world.releases = structuredClone(seed.releases);
	world.tap = { ...seed.tap };
	world.tapCommits = [...seed.tapCommits];
	return world;
}

/** What an installed client on `local` gets when it checks right now, on every platform. */
function checkClients(world: World, channel: UpdateChannel, before: ReleaseFixture) {
	for (const p of releaseFiles(channel)) {
		const manifest = world.json<UpdateManifest & FeedManifest>(p.manifest);
		const payload = world.json<{ version: string; hash: string }>(p.payload);
		const local = { version: before.version.split("+")[0], hash: "installed", channel, buildOrder: before.buildOrder };
		const decision = decideUpdate(local, channel, manifest, isNewerVersion);
		if (decision.kind === "none") continue;
		expect(decision.kind).toBe("update");
		expect(payload.hash, `${p.platform} is offered ${manifest.version} but would download another build`).toBe(manifest.hash);
		if (channel !== "stable") continue;
		const github = world.releases.get(`v${manifest.version}`);
		expect(github?.draft, "clients are offered a version whose release page is not public").toBe(false);
		expect(world.tap["Casks/dev3.rb"]).toContain(`version "${manifest.version}"`);
	}
}

/** Everything a stable release leaves behind describes one build. */
function expectOneRelease(world: World, fixture: ReleaseFixture) {
	const tag = `v${fixture.version}`;
	const record = world.json<{ sha: string; files: Record<string, string> }>(`${tag}/${RECORD_FILE}`);
	expect(record.sha).toBe(fixture.sha);
	expect(Object.keys(record.files).sort()).toEqual(expectedFiles("stable").sort());
	for (const [name, hash] of Object.entries(record.files)) expect(digest(world.bucket.get(`${tag}/${name}`) as string), name).toBe(hash);
	for (const p of releaseFiles("stable")) {
		for (const name of [p.payload, p.manifest]) expect(digest(world.bucket.get(name) as string), `${name} at the feed root`).toBe(record.files[name]);
		if (p.os !== "win") expect(world.tap["Formula/dev3.rb"]).toContain(record.files[`dev3-cli-${p.platform}.tar.gz`]);
	}
	expect(world.tap["Casks/dev3.rb"]).toContain(record.files["stable-macos-arm64-dev-3.0.dmg"]);
	const github = world.releases.get(tag);
	expect(github?.draft).toBe(false);
	expect(github?.assets).toEqual(Object.fromEntries(stableAssets().map((name) => [name, `sha256:${record.files[name]}`])));
	expect(world.tapCommits.filter((message) => message.includes(fixture.version))).toHaveLength(1);
}

const PREVIOUS = stable({ version: "1.67.0", sha: OLD_SHA, buildOrder: 100, build: "old" });
const PREVIOUS_CANARY = canary({ sha: OLD_SHA, buildOrder: 199, build: "old" });

describe("a stable release", () => {
	it("publishes every platform, with every manifest after everything else", async () => {
		const world = await published(PREVIOUS);
		const manifests = releaseFiles("stable").map((p) => p.manifest);
		const moved = () => manifests.filter((name) => world.json<FeedManifest>(name).version === "1.68.0").length;
		const timeline: number[] = [];
		world.afterWrite = () => timeline.push(moved());
		await release(world, stable());
		expectOneRelease(world, stable());
		expect(timeline.slice(-5)).toEqual([1, 2, 3, 4, 5]);
		expect(timeline.slice(0, -5).every((count) => count === 0)).toBe(true);
	});

	for (const rebuilt of [false, true]) {
		it(`survives a stop after any single write and finishes when ${rebuilt ? "all jobs are rebuilt" : "only the publish job reruns"}`, async () => {
			const total = await published(PREVIOUS).then(async (world) => (await release(world, stable()), world.writes));
			expect(total).toBeGreaterThan(40);
			for (let stop = 1; stop <= total; stop++) {
				const world = await published(PREVIOUS);
				world.stopAfter = stop;
				await expect(release(world, stable()), `stop ${stop}`).rejects.toThrow(Crash);
				checkClients(world, "stable", PREVIOUS);
				world.stopAfter = Number.POSITIVE_INFINITY;
				world.afterWrite = () => checkClients(world, "stable", PREVIOUS);
				await release(world, stable({ build: rebuilt ? "second" : "first" }));
				expectOneRelease(world, stable());
			}
		}, 30_000);
	}

	it("changes nothing visible when a finished release is run again", async () => {
		const world = await published(PREVIOUS);
		await release(world, stable());
		const before = new Map(world.bucket);
		await release(world, stable({ build: "second" }));
		expect(world.bucket).toEqual(before);
		expectOneRelease(world, stable());
	});

	it("updates clients of the two previous versions on every platform", async () => {
		const world = await published(PREVIOUS);
		await release(world, stable());
		for (const version of ["1.67.0", "1.66.0"]) {
			for (const p of releaseFiles("stable")) {
				const local = { version, hash: "installed", channel: "stable" };
				expect(decideUpdate(local, "stable", world.json<UpdateManifest>(p.manifest), isNewerVersion)).toEqual({ kind: "update", version: "1.68.0" });
			}
		}
	});

	it("writes nothing in a dry run, under a tag that is not a version", async () => {
		const world = await published(PREVIOUS);
		writeRelease(dir, stable());
		const ready = await prepareRelease({ channel: "stable", tag: "test-whole-release", sha: SHA }, dir, world.remotes, { dryRun: true });
		expect(ready.publish).toBe(false);
		expect(world.writes).toBe(0);
	});
});

describe("a release that must not go out", () => {
	const refuses = async (world: World, fixture: ReleaseFixture, spoil: () => void, message: RegExp) => {
		writeRelease(dir, fixture);
		spoil();
		await expect(prepareRelease(requestFor(fixture), dir, world.remotes, { dryRun: false })).rejects.toThrow(message);
		expect(world.writes).toBe(0);
	};

	for (const channel of ["stable", "canary"] as const) {
		const fixture = channel === "stable" ? stable() : canary();
		const previous = channel === "stable" ? PREVIOUS : PREVIOUS_CANARY;
		it.each(expectedFiles(channel))(`${channel} without %s`, async (name) => {
			await refuses(await published(previous), fixture, () => rmSync(join(dir, name)), /missing/);
		});
	}

	it("mixes two commits, two builds of one platform, or carries a damaged or stray file", async () => {
		const world = await published(PREVIOUS);
		const other = releaseContents(stable({ sha: OLD_SHA, build: "other" }));
		const put = (name: string, content: string) => () => writeFileSync(join(dir, name), content);
		await refuses(world, stable(), put("stable-linux-arm64-update.json", other["stable-linux-arm64-update.json"]), /was built from b+, not a+/);
		const payload = "stable-win-x64-dev-3.0.tar.zst";
		await refuses(world, stable(), put(payload, other[payload]), /its manifest promises/);
		await refuses(world, stable(), put("dev3-cli-linux-x64.tar.gz", "TRUNCATED"), /damaged/);
		await refuses(world, stable(), put("launcher.exe", "x"), /belongs to no platform/);
		await refuses(world, stable({ version: "1.68.0" }), put("stable-macos-x64-update.json", ""), /is empty/);
	});

	it("is older than the feed, reuses a tag, or has unknown archived files", async () => {
		const world = await published(stable({ version: "1.69.0", sha: OLD_SHA, buildOrder: 300 }));
		await refuses(world, stable(), () => {}, /newer build is already out/);
		await refuses(world, stable({ version: "1.69.0" }), () => {}, /already serves 1\.69\.0 from commit/);
		world.bucket.delete(`v1.69.0/${RECORD_FILE}`);
		await refuses(world, stable({ version: "1.69.0", sha: OLD_SHA, buildOrder: 300 }), () => {}, /Release a new version/);
	});

	it("cannot be compared with the feed", async () => {
		const world = await published(PREVIOUS);
		world.remotes.read = async () => ({ kind: "undecidable", detail: "403 AccessDenied" });
		await refuses(world, stable(), () => {}, /403 AccessDenied/);
	});
});

describe("Canary", () => {
	const expectOneCanary = (world: World, fixture: ReleaseFixture) => {
		const files = releaseContents(fixture);
		for (const p of releaseFiles("canary")) {
			for (const name of [p.payload, p.manifest]) expect(world.bucket.get(name)).toBe(files[name]);
			if (p.os !== "win") expect(world.bucket.has(`${fixture.sha}/dev3-cli-${p.platform}.tar.gz`)).toBe(true);
		}
		expect(world.page).toEqual(expectedFiles("canary").map((name) => digest(files[name])));
	};

	it("survives a stop after any single write; the next tick rebuilds and finishes", async () => {
		const total = await published(PREVIOUS_CANARY).then(async (world) => (await release(world, canary()), world.writes));
		for (let stop = 1; stop <= total; stop++) {
			const world = await published(PREVIOUS_CANARY);
			world.stopAfter = stop;
			await expect(release(world, canary())).rejects.toThrow(Crash);
			checkClients(world, "canary", PREVIOUS_CANARY);
			world.stopAfter = Number.POSITIVE_INFINITY;
			await release(world, canary({ build: "second" }));
			expectOneCanary(world, canary({ build: "second" }));
			expect(world.releases.size + world.tapCommits.length, "Canary touches neither version releases nor the tap").toBe(0);
		}
	}, 30_000);

	it("lets a newer commit finish after an older run died half-way, and never goes back", async () => {
		const world = await published(PREVIOUS_CANARY);
		world.stopAfter = 8;
		await expect(release(world, canary())).rejects.toThrow(Crash);
		world.stopAfter = Number.POSITIVE_INFINITY;
		const newer = canary({ sha: "c".repeat(40), buildOrder: 201 });
		await release(world, newer);
		expectOneCanary(world, newer);
		const before = world.writes;
		expect(await release(world, canary())).toMatchObject({ publish: false, reason: expect.stringContaining("newer build") });
		expect(world.writes).toBe(before);
		expectOneCanary(world, newer);
	});
});
