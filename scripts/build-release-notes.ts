/**
 * Prints the full Markdown "what's new" section for the GitHub Release body —
 * Features, then Fixes, then Refactors, each line whole and led by its PR number - for the current release
 * window (the same window as the update popover; see build-update-changelog.ts).
 * Prints nothing on failure so a broken step never blocks publishing.
 *
 * Usage: `bun scripts/build-release-notes.ts <version?>` (version also read from
 * the RELEASE_TAG env var); it heads the section as "What's new in <version>".
 */

import { join } from "path";
import { existsSync } from "fs";
import type { ChangelogEntry } from "../src/shared/types";
import { DEFAULT_REPO } from "../src/shared/changelog-credits";
import { fullEntryTitle } from "../src/shared/site-changelog";
import { buildReleaseNotesSections, changelogEntryKey, renderReleaseNotesMarkdown } from "../src/shared/update-changelog";
import { pullRequestsByEntry, selectReleaseWindowFromGit } from "./release-window";

const root = join(import.meta.dir, "..");
const version = process.argv[2] || process.env.RELEASE_TAG || undefined;

/** GitHub drops text like `<name>` as an unknown HTML tag, unless it sits in inline code. */
function escapeTags(text: string): string {
	return text.replace(/`[^`]*`|</g, (match) => (match === "<" ? "\\<" : match));
}

function releaseNoteLine(entry: ChangelogEntry, pr: string | undefined): string {
	// GitHub adds the PR's title to a bare "#123" at the start of a list item; an explicit link stays a number.
	const number = pr ? `[#${pr}](https://github.com/${DEFAULT_REPO}/pull/${pr}) - ` : "";
	const headline = entry.type === "feature" && entry.short ? `**${entry.short.replace(/\.$/, "")}**: ` : "";
	return `${number}${escapeTags(`${headline}${fullEntryTitle(entry)}`)}`;
}

async function main() {
	const changelogPath = join(root, "changelog.json");
	if (!existsSync(changelogPath)) return;
	const entries: ChangelogEntry[] = JSON.parse(await Bun.file(changelogPath).text());
	const prs = pullRequestsByEntry();
	const lines = selectReleaseWindowFromGit(entries).map((entry) => ({
		...entry,
		title: releaseNoteLine(entry, prs.get(changelogEntryKey(entry))),
	}));
	const sections = buildReleaseNotesSections(lines);
	process.stdout.write(renderReleaseNotesMarkdown(sections, version));
}

main().catch(() => {});
