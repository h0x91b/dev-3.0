import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { projectStorageKey } from "../../shared/project-storage-key";
import { collectChatImageReport, renderChatImages } from "../commands/doctor-chat-images";

const NOW = Date.parse("2026-12-25T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(NOW - days * DAY).toISOString();
const id = (n: number) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;

let home = "";
const json = (path: string, value: unknown) => writeFileSync(join(home, path), JSON.stringify(value));
beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "dev3-doctor-chat-images-"));
	const data = `data/${projectStorageKey("/repo")}`;
	mkdirSync(join(home, data), { recursive: true });
	json("projects.json", [{ id: "p", name: "p", path: "/repo" }]);
	json(`${data}/tasks.json`, [
		{ id: id(1), status: "completed", movedAt: daysAgo(40) },
		{ id: id(2), status: "cancelled", movedAt: daysAgo(10) },
		{ id: id(3), status: "in-progress", movedAt: daysAgo(90) },
	]);
	for (const n of [1, 2, 3]) {
		const images = join(home, data, "harness", id(n), "images");
		mkdirSync(images, { recursive: true });
		writeFileSync(join(images, "a".repeat(64)), Buffer.alloc(1024 * n));
	}
	const inline = { type: "message", id: "m", message: { role: "user", content: [{ type: "image", mimeType: "image/png", data: "A".repeat(4096) }, { type: "image", mimeType: "image/png", data: "B".repeat(4096) }] } };
	writeFileSync(join(home, data, "harness", id(1), "2026_s.jsonl"), `${JSON.stringify(inline)}\n`);
	json("worktree-cleanup.json", { chatImagesStartedAt: daysAgo(100), chatImagesRemoved: { files: 7, bytes: 2 * 1024 * 1024 } });
});
afterEach(() => rmSync(home, { recursive: true, force: true }));
const collect = () => collectChatImageReport({ dev3Home: home, now: NOW, readFile: (path) => readFileSync(path, "utf8") });

describe("doctor's chat images", () => {
	it("counts closed tasks alone, images inside a session too, by when they go", () => {
		expect(collect()).toEqual({
			closed: { files: 4, bytes: 3 * 1024 + 8192 },
			due: { files: 3, bytes: 1024 + 8192 },
			soon: { files: 1, bytes: 2048 },
			removed: { files: 7, bytes: 2 * 1024 * 1024 },
			enabled: true,
		});
	});

	it("shows the first week's grace: nothing is due before a first run", () => {
		json("worktree-cleanup.json", {});
		expect(collect()).toMatchObject({ due: { files: 0 }, soon: { files: 4 }, removed: { files: 0 } });
	});

	it("says what was freed and what is due, and that nothing goes while the cleanup is off", () => {
		expect(renderChatImages(collect())).toContain("Due now: 3 images, 9 KB. Due within 30 days: 1 image, 2 KB. Removed so far: 7 images, 2 MB.");
		expect(renderChatImages(collect())).not.toContain("off in Settings");
		json("settings.json", { autoCleanupTaskHistory: false });
		expect(renderChatImages(collect())).toContain("off in Settings");
	});
});
