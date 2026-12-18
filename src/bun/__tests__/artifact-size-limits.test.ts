import { describe, expect, it } from "vitest";
import { artifactSizeProblems, formatArtifactSizeProblems } from "../../shared/artifact-size-limits";

const MB = 1024 * 1024;

describe("artifactSizeProblems", () => {
	it("passes an artifact that fits every cap", () => {
		expect(artifactSizeProblems({ page: { label: "index.html", bytes: MB }, assets: [{ label: "a.png", bytes: 25 * MB, media: false }, { label: "b.mp4", bytes: 16 * MB, media: true }] })).toEqual([]);
	});

	it("reports every file over its own cap and both totals in one pass", () => {
		const problems = artifactSizeProblems({
			page: { label: "index.html", bytes: 51 * MB },
			assets: [
				{ label: "hero.png", bytes: 27 * MB, media: false },
				{ label: "a.mp4", bytes: 17 * MB, media: true },
				{ label: "b.mp4", bytes: 16 * MB, media: true },
				{ label: "c.mp4", bytes: 16 * MB, media: true },
				{ label: "d.png", bytes: 25 * MB, media: false },
			],
		});
		expect(problems.map((problem) => [problem.scope, problem.label])).toEqual([
			["page", "index.html"],
			["asset", "hero.png"],
			["media", "a.mp4"],
			["media-total", ""],
			["asset-total", ""],
		]);
	});

	it("formats one line per problem plus each applicable fix once, with exact bytes when MB rounding would hide the overrun", () => {
		const { headline, lines } = formatArtifactSizeProblems(artifactSizeProblems({
			page: { label: "index.html", bytes: 1 },
			assets: [
				{ label: "a.mp4", bytes: 16 * MB + 1, media: true },
				{ label: "b.webm", bytes: 20 * MB, media: true },
			],
		}));
		expect(headline).toBe("Artifact is over the size limit, so nothing was published:");
		expect(lines).toEqual([
			"- a.mp4 is 16,777,217 bytes (max 16 MB per clip)",
			"- b.webm is 20 MB (max 16 MB per clip)",
			"Shorten the clip, or re-encode it at a lower bitrate or resolution.",
		]);
	});
});
