import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type Project, type Task } from "../../shared/types";
import { ARTIFACT_TEMPLATE_FILES, ARTIFACT_TEMPLATE_VERSION } from "../../shared/artifact-template";
import { ensureArtifactTemplate, seedCustomArtifactTemplate } from "../artifact-template";

const tempDirs: string[] = [];

function tempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

function project(path: string, kind?: "git" | "virtual"): Project {
	return { id: "project-1", name: "Example", path, kind } as Project;
}

function task(): Task {
	return { id: "12345678-1234-1234-1234-123456789abc", title: "Example" } as Task;
}

afterEach(() => {
	for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("artifact template provisioning", () => {
	it("copies the bundled starter into a versioned task-local sibling of the worktree", () => {
		const root = tempDir("dev3-artifact-template-");
		const sourceDir = join(root, "bundle");
		const taskContainerDir = join(root, "task-container");
		mkdirSync(sourceDir, { recursive: true });
		writeFileSync(join(sourceDir, "index.html"), "<html>starter</html>");
		writeFileSync(join(sourceDir, "report.js"), "report");
		writeFileSync(join(sourceDir, "app.css"), "css");
		writeFileSync(join(sourceDir, "app.js"), "js");
		writeFileSync(join(sourceDir, "AUTHORING.md"), "Authoring guide");
		writeFileSync(join(sourceDir, "REFERENCE.md"), "Reference");
		writeFileSync(join(sourceDir, "dev3-icon.png"), "png");

		const result = ensureArtifactTemplate(project("/repo"), task(), {
			sourceDir,
			taskContainerDir,
		});

		expect(result).toBe(join(taskContainerDir, `artifact-template-v${ARTIFACT_TEMPLATE_VERSION}`));
		expect(readFileSync(join(result, "index.html"), "utf8")).toBe("<html>starter</html>");
		expect(readFileSync(join(result, "report.js"), "utf8")).toBe("report");
		expect(readFileSync(join(result, "app.css"), "utf8")).toBe("css");
		expect(readFileSync(join(result, "app.js"), "utf8")).toBe("js");
		expect(readFileSync(join(result, "AUTHORING.md"), "utf8")).toBe("Authoring guide");
		expect(readFileSync(join(result, "dev3-icon.png"), "utf8")).toBe("png");
	});

	it("restores managed files without deleting unrelated task-local files", () => {
		const root = tempDir("dev3-artifact-refresh-");
		const sourceDir = join(root, "bundle");
		const taskContainerDir = join(root, "task-container");
		mkdirSync(sourceDir, { recursive: true });
		for (const [name, body] of [
			["index.html", "fresh"],
			["report.js", "report"],
			["app.css", "css"],
			["app.js", "js"],
			["AUTHORING.md", "guide"],
			["REFERENCE.md", "reference"],
			["dev3-icon.png", "png"],
		]) {
			writeFileSync(join(sourceDir, name), body);
		}
		const target = ensureArtifactTemplate(project("/repo"), task(), { sourceDir, taskContainerDir });
		writeFileSync(join(target, "index.html"), "damaged");
		writeFileSync(join(target, "keep-me.txt"), "user file");

		ensureArtifactTemplate(project("/repo"), task(), { sourceDir, taskContainerDir });

		expect(readFileSync(join(target, "index.html"), "utf8")).toBe("fresh");
		expect(readFileSync(join(target, "keep-me.txt"), "utf8")).toBe("user file");
	});

	it("seeds an empty folder with the dev3 template and never touches one with files", () => {
		const empty = join(tempDir("dev3-custom-seed-"), "mine");
		expect(seedCustomArtifactTemplate(empty)).toEqual({ dir: empty, seeded: true });
		for (const file of ARTIFACT_TEMPLATE_FILES) expect(existsSync(join(empty, file))).toBe(true);
		expect(readFileSync(join(empty, "CUSTOMIZE.md"), "utf8")).toContain("AUTHORING.md");

		writeFileSync(join(empty, "index.html"), "<p>mine</p>");
		expect(seedCustomArtifactTemplate(empty).seeded).toBe(false);
		expect(readFileSync(join(empty, "index.html"), "utf8")).toBe("<p>mine</p>");
	});
});

