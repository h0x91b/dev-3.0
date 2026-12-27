#!/usr/bin/env bun
/**
 * Fills every `data-release-size="<asset>"` element in docs/index.html with the
 * size of that asset in the latest GitHub Release. Runs in the Pages deploy
 * (.github/workflows/pages.yml); the committed number is only a fallback.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const INDEX = join(import.meta.dir, "..", "docs", "index.html");
const REPO = process.env.GITHUB_REPOSITORY || "h0x91b/dev-3.0";

const proc = Bun.spawnSync(["gh", "release", "view", "--repo", REPO, "--json", "tagName,assets"], { stderr: "pipe" });
if (proc.exitCode !== 0) throw new Error(`gh release view failed: ${proc.stderr.toString().trim()}`);
const release: { tagName: string; assets: { name: string; size: number }[] } = JSON.parse(proc.stdout.toString());
const sizes = new Map(release.assets.map((a) => [a.name, a.size]));

const html = readFileSync(INDEX, "utf8").replace(
	/(<span data-release-size="([^"]+)">)[^<]*(<\/span>)/g,
	(whole, open: string, asset: string, close: string) => {
		const bytes = sizes.get(asset);
		if (!bytes) {
			console.log(`::warning title=Release size::${release.tagName} has no ${asset}; the page keeps its committed size`);
			return whole;
		}
		// The same unit the GitHub release page shows (MiB, labelled MB).
		const label = `${Math.round(bytes / 1024 / 1024)}&nbsp;MB`;
		console.log(`[release-sizes] ${asset} ${label} (${release.tagName})`);
		return `${open}${label}${close}`;
	},
);
writeFileSync(INDEX, html);
