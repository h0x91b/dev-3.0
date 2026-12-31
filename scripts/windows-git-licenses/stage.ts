/** The build hook: refuses a Git tree the pins do not cover, and puts the notices into it. */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { here, type Pins, SOURCE_DIR, sourceBundleName } from "./lib";
import { RELEASE_BASE_URL } from "../../src/shared/release-feed";

export function addGitLicenses(gitDir: string, archiveSha256: string): void {
	const pins = JSON.parse(readFileSync(join(here, "pins.json"), "utf8")) as Pins;
	if (pins.portableGit.sha256 !== archiveSha256) throw new Error("PortableGit changed: run scripts/windows-git-licenses/pin.ts");
	const covered = new Set(readFileSync(join(here, "ownership.txt"), "utf8").split("\n").map((line) => line.split("\t")[0]));
	const unknown = readdirSync(gitDir, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile())
		.map((entry) => relative(gitDir, join(entry.parentPath, entry.name)).replaceAll("\\", "/"))
		.filter((file) => !covered.has(file));
	if (unknown.length) throw new Error(`files without a pinned source, run scripts/windows-git-licenses/pin.ts:\n${unknown.join("\n")}`);
	const header = [
		`This folder is a subset of Git for Windows (PortableGit ${pins.portableGit.version}).`,
		"Each component keeps its own licence; the texts are below.",
		"",
		"Corresponding source, including the build scripts:",
		`${RELEASE_BASE_URL}/${SOURCE_DIR}/${sourceBundleName()}`,
	];
	writeFileSync(join(gitDir, "THIRD-PARTY-NOTICES.txt"), `${header.join("\n")}\n\n${readFileSync(join(here, "NOTICES.txt"), "utf8")}`);
}
