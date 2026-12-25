import { describe, expect, it } from "vitest";
import { KEEP_NEWEST, planRetention, type BucketObject, type ManifestRef } from "../../shared/release-retention";

const sha = (n: number) => n.toString(16).padStart(40, "0");
const day = (n: number) => new Date(Date.UTC(2026, 9, 1 + n)).toISOString();

function dir(name: string, uploaded: string, files = 2): BucketObject[] {
	return Array.from({ length: files }, (_, i) => ({ key: `dev-3.0/${name}/file-${i}`, size: 100, lastModified: uploaded }));
}

const CURRENT_CANARY = sha(999);
const KEYS = ["dev-3.0/canary-macos-arm64-update.json", "dev-3.0/stable-macos-arm64-update.json"];
const MANIFESTS: ManifestRef[] = [
	{ key: KEYS[0], version: "1.57.1+canary.00000999", sha: CURRENT_CANARY },
	{ key: KEYS[1], version: "1.57.1", sha: sha(500) },
];

function plan(objects: BucketObject[], overrides: Partial<Parameters<typeof planRetention>[0]> = {}) {
	return planRetention({ objects, manifests: MANIFESTS, expectedManifestKeys: KEYS, formulaVersion: "1.57.1", ...overrides });
}

const verdict = (p: ReturnType<typeof planRetention>, name: string) => p.dirs.find((d) => d.dir === name);

describe("planRetention", () => {
	it("never marks the build a manifest points at, however old it is", () => {
		const fillers = Array.from({ length: KEEP_NEWEST.canary }, (_, i) => dir(sha(i + 1), day(20))).flat();
		const p = plan([...dir(CURRENT_CANARY, day(-300)), ...fillers, ...dir("v1.57.1", day(-300)), ...dir("v1.50.0", day(10)), ...dir("v1.51.0", day(11)), ...dir("v1.52.0", day(12))]);
		expect(verdict(p, CURRENT_CANARY)?.keep).toBe(`sha in ${KEYS[0]}`);
		expect(verdict(p, "v1.57.1")?.keep).toBe(`version in ${KEYS[1]}`);
	});

	it("protects the Homebrew formula's version even when no manifest names it", () => {
		const p = plan([...dir("v1.40.0", day(-200)), ...Array.from({ length: 5 }, (_, i) => dir(`v1.5${i}.0`, day(i))).flat()], { formulaVersion: "1.40.0" });
		expect(verdict(p, "v1.40.0")?.keep).toBe("Homebrew formula version");
	});

	it("marks only superseded archive dirs, never the root feed or unknown dirs", () => {
		const objects = [
			{ key: "dev-3.0/stable-macos-arm64-dev-3.0.app.tar.zst", size: 1, lastModified: day(-500) },
			{ key: "dev-3.0/canary-macos-arm64-update.json", size: 1, lastModified: day(-500) },
			...dir("not-a-release", day(-500)),
			...dir(sha(7), day(-500)),
		];
		const p = plan(objects, { formulaVersion: "1.57.1" });
		expect(p.dirs.map((d) => d.dir)).toEqual([sha(7)]);
	});

	it("refuses to plan when a manifest was not read", () => {
		expect(() => plan([], { manifests: MANIFESTS.slice(0, 1) })).toThrow(/manifests not read: dev-3.0\/stable-macos-arm64-update.json/);
	});
});

