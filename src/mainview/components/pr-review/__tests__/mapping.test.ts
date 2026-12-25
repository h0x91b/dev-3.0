import { describe, expect, it } from "vitest";
import type { PRReviewThread, TaskDiffFile } from "../../../../shared/types";
import type { DiffSideKey } from "../../diff-hunks";
import { buildThreadFixPrompt, groupGithubThreadsByFile, locateThread, partitionThreadsForDiff } from "../mapping";

function makeFile(overrides: Partial<TaskDiffFile> = {}): TaskDiffFile {
	return {
		id: "src/app.ts",
		status: "modified",
		displayPath: "src/app.ts",
		oldPath: "src/app.ts",
		newPath: "src/app.ts",
		oldContent: 'const a = "one";\n',
		newContent: 'const a = "two";\nconst b = 3;\n',
		hunks: null,
		insertions: 2,
		deletions: 1,
		...overrides,
	};
}

function makeThread(overrides: Partial<PRReviewThread> = {}): PRReviewThread {
	return {
		id: "th1",
		path: "src/app.ts",
		line: 1,
		originalLine: 1,
		startLine: null,
		diffSide: "RIGHT",
		isResolved: false,
		isOutdated: false,
		comments: [
			{
				id: "c1",
				author: "alice",
				isBot: false,
				body: "Rename this variable.",
				createdAt: "2026-07-18T10:00:00Z",
				url: "https://github.com/acme/widget/pull/42#discussion_r1",
			},
		],
		...overrides,
	};
}

describe("groupGithubThreadsByFile", () => {
	it("groups threads under the matching diff file id", () => {
		const groups = groupGithubThreadsByFile([makeFile()], [makeThread()], { showResolved: false });
		expect(groups.byFile["src/app.ts"]).toHaveLength(1);
		expect(groups.unmappedCount).toBe(0);
	});
});

describe("partitionThreadsForDiff", () => {
	const renderedLines: Record<DiffSideKey, number[]> = { oldFile: [1], newFile: [1, 2] };
	const isRendered = (side: DiffSideKey, line: number) => renderedLines[side].includes(line);

	it("anchors LEFT threads onto the old side", () => {
		const { inline } = partitionThreadsForDiff([makeThread({ diffSide: "LEFT", line: 1 })], isRendered);
		expect(inline.oldFile[1]).toHaveLength(1);
	});

	it("sends threads whose line the diff does not render to the outdated group", () => {
		// The worktree moved past the PR head: GitHub still reports line 466,
		// but the rendered diff has no such row.
		const { outdated } = partitionThreadsForDiff([makeThread({ line: 466 })], isRendered);
		expect(outdated).toHaveLength(1);
	});
});

describe("buildThreadFixPrompt", () => {
	it("includes the file, line, snippet, comment bodies, and thread link", () => {
		const thread = makeThread();
		const prompt = buildThreadFixPrompt(thread, locateThread([makeFile()], thread));
		expect(prompt).toContain("File: src/app.ts, line 1");
		expect(prompt).toContain('+const a = "two";');
		expect(prompt).toContain("[alice] wrote:");
		expect(prompt).toContain("Rename this variable.");
		expect(prompt).toContain("https://github.com/acme/widget/pull/42#discussion_r1");
	});
});
