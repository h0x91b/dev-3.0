/**
 * Tripwires for the two-channel update logic.
 *
 * Every assertion here exists because the thing it pins FAILS SILENTLY when broken: the
 * settings coercion degrades an unknown channel instead of crashing, the semver comparator
 * swallows build metadata instead of throwing, and a wrong ordering rule reports "no
 * update" rather than an error. None of them produce a stack trace, so none of them would
 * be noticed without a test. See decisions/2026/08/06/stable-canary-update-channels.md.
 */

import { describe, expect, it } from "vitest";
import { isNewerVersion } from "../../shared/version";
import { coerceUpdateChannel, decideUpdate, canaryDisplayVersion, parseDisplayVersion, type LocalBuild, type UpdateManifest } from "../../shared/update-channel";

const stableBundle: LocalBuild = { version: "1.42.0", hash: "hash-stable", channel: "stable", buildOrder: 1580 };
const canaryBundle: LocalBuild = { version: "1.42.0", hash: "hash-canary", channel: "canary", buildOrder: 1580 };

describe("the persisted channel value", () => {
	it("degrades every unrecognised value to stable, which is what makes the rename safe", () => {
		// LOAD-BEARING, not tidiness. ~/.dev3.0/settings.json is shared by every installed
		// version on the machine, so an N-2 build can read a channel name it has never heard
		// of. Degrading to stable is what made the `unstable` → `canary` rename need no
		// migration at all — the old value simply stops matching — and what stops an old
		// build aiming its updater at a feed that does not exist for it.
		// "unstable" leads the list on purpose: it is the retired name, so it is exactly what
		// a settings file written by v1.42.1 still contains today.
		for (const rejected of ["unstable", "beta", "dev", "STABLE", "Canary", "", null, undefined, 7, {}]) {
			expect(
				coerceUpdateChannel(rejected, true),
				`coerceUpdateChannel(${JSON.stringify(rejected)}) must fall back to "stable". An unrecognised channel that survives points the updater at a feed with no manifest, which returns 403 and reads to the user as "you are up to date" forever. Fix: keep the exact-match check in src/shared/update-channel.ts.`,
			).toBe("stable");
		}
	});
});

describe("staying on stable orders by semver", () => {
	it("offers nothing when the feed republishes the same version with a new hash", () => {
		// A rebuild of the same release changes the hash but not the version. Ordering by
		// hash here would reinstall the app for no reason.
		const remote: UpdateManifest = { version: "1.42.0", hash: "hash-rebuilt" };
		expect(
			decideUpdate(stableBundle, "stable", remote, isNewerVersion),
			"stable must ignore a hash change at the same version. If this offers an update, the hash comparison leaked out of the channel-switch path and every republish now costs users a download and a restart.",
		).toEqual({ kind: "none" });
	});
});

describe("staying on canary orders by the monotonic build counter", () => {
	it("offers a build with a higher counter, never a lower one", () => {
		const remote: UpdateManifest = { version: "1.42.0", hash: "hash-newer", sha: "deadbee", buildOrder: 1581 };
		expect(decideUpdate(canaryBundle, "canary", remote, isNewerVersion)).toEqual({
			kind: "update",
			version: "1.42.0",
		});
		// …and never one with a LOWER counter.
		const older: UpdateManifest = { version: "1.42.0", hash: "hash-older", sha: "cafe123", buildOrder: 1579 };
		expect(decideUpdate(canaryBundle, "canary", older, isNewerVersion)).toEqual({ kind: "none" });
	});

	it("reports an error rather than guessing when the manifest has no counter", () => {
		// Falling back to semver or hash here is the silent breakage this module exists to
		// prevent: semver would say "no update" forever, hash would reinstall on republish.
		const remote: UpdateManifest = { version: "1.42.0", hash: "hash-newer" };
		const decision = decideUpdate(canaryBundle, "canary", remote, isNewerVersion);
		expect(
			decision.kind,
			"an canary manifest with no buildOrder must be an ERROR, not `none` and not a fallback comparison. A fallback would be invisible: semver reports no-update forever, hash reinstalls on every republish. Fix: publish buildOrder from create-release-artifacts.sh.",
		).toBe("error");
	});
});

describe("the published version says which build it is", () => {
	it("round-trips what create-release-artifacts.sh writes", () => {
		// The script writes with canaryDisplayVersion and the UI reads with this. If the two
		// ever drift, the popover silently stops naming the channel — no error anywhere.
		expect(parseDisplayVersion(canaryDisplayVersion("1.42.3", "a0981f55"))).toEqual({
			core: "1.42.3",
			channel: "canary",
			sha: "a0981f55",
		});
		// A stable version carries no channel, so the UI adds no badge.
		expect(parseDisplayVersion("1.42.3")).toEqual({ core: "1.42.3" });
	});
});

describe("crossing channels states a direction, never an update", () => {
	// THE SUFFIX MADE THIS A LIVE BUG THE DAY IT REACHED THE FEED, and the fixture above
	// could not see it because it was written while every canary manifest still published a
	// bare version. `isNewerVersion` does not ignore `+canary.<sha>` — it turns the patch
	// component into NaN and then 0 — so an offered `1.42.3+canary.<sha>` compares as
	// `1.42.0` against a running `1.42.3`.
	it("does not call the canary build of the SAME release a downgrade", () => {
		const running: LocalBuild = { ...stableBundle, version: "1.42.3" };
		const remote: UpdateManifest = {
			version: canaryDisplayVersion("1.42.3", "a0981f55"),
			hash: "hash-canary",
			buildOrder: 1622,
		};
		expect(
			decideUpdate(running, "canary", remote, isNewerVersion),
			"a stable user switching to the canary build of the SAME release must not be warned about a downgrade. `installsOlderBuild: true` here means the version went into the comparator with its `+canary.<sha>` still attached: the patch reads as 0, `1.42.3+canary.x` compares as `1.42.0`, and the most ordinary crossing there is reports a phantom downgrade. Fix: coreVersion() both sides before comparing — do NOT teach isNewerVersion about build metadata, that path is dead on purpose.",
		).toEqual({
			kind: "switch",
			version: "1.42.3+canary.a0981f55",
			to: "canary",
			installsOlderBuild: false,
		});
	});

	it("still reports a real downgrade when the canary feed is behind a newer release", () => {
		// The flag must stay useful, not just quiet: an older canary build IS an older build.
		const running: LocalBuild = { ...stableBundle, version: "1.43.0" };
		const remote: UpdateManifest = {
			version: canaryDisplayVersion("1.42.3", "a0981f55"),
			hash: "hash-canary",
			buildOrder: 1622,
		};
		expect(
			(decideUpdate(running, "canary", remote, isNewerVersion) as { installsOlderBuild: boolean }).installsOlderBuild,
			"stripping the suffix must not blunt the warning. A canary build cut from 1.42.3 IS older than a running 1.43.0, and the user has to be told, because an older build then reads state a newer one already wrote.",
		).toBe(true);
	});

	it("rejects a manifest with no hash on every path", () => {
		expect(decideUpdate(stableBundle, "stable", { version: "1.43.0", hash: "" }, isNewerVersion).kind).toBe("error");
	});
});

