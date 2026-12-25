import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readTranscriptWindow, transcriptPieces, transcriptWindowWarning } from "../transcript-window";
import { parseTranscriptFile } from "../conversation-parse";

let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "transcript-window-"));
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

function write(name: string, body: string): string {
	const path = join(dir, name);
	writeFileSync(path, body);
	return path;
}

const lines = (count: number, width = 9): string[] =>
	Array.from({ length: count }, (_, i) => `L${String(i).padStart(width - 1, "0")}`);

describe("transcriptPieces", () => {
	it("returns every line whole, also one longer than a piece and letters of several bytes", () => {
		const all = ["первая", "x", "очень длинная строка ".repeat(20), "last, no line break"];
		const pieces = [...transcriptPieces(write("pieces.jsonl", all.join("\n")), 16)];
		expect(pieces.length).toBeGreaterThan(2);
		expect(pieces.join("")).toBe(all.join("\n"));
		expect(pieces.slice(0, -1).every((piece) => piece.endsWith("\n"))).toBe(true);
	});
});

describe("readTranscriptWindow", () => {
	it("reads a file within the budget whole", () => {
		const body = `${lines(10).join("\n")}\n`;
		const window = readTranscriptWindow(write("small.jsonl", body), body.length);
		expect(window).toEqual({ text: body, sizeBytes: body.length, omittedBytes: 0, headBytes: body.length, tailBytes: 0 });
		expect(transcriptWindowWarning(window)).toBeNull();
	});

	it("keeps whole lines from the start and the end of a file over the budget, about 20/80", () => {
		const all = lines(100);
		const body = `${all.join("\n")}\n`;
		// 10-byte lines, 200-byte budget: 40 bytes of head, 160 of tail.
		const window = readTranscriptWindow(write("big.jsonl", body), 200);
		const kept = window.text.split("\n").filter(Boolean);

		expect(kept.slice(0, 4)).toEqual(all.slice(0, 4));
		expect(kept.slice(4)).toEqual(all.slice(-16));
		expect(kept.every((line) => all.includes(line))).toBe(true);
		expect(window.headBytes).toBe(40);
		expect(window.tailBytes).toBe(160);
		expect(window.omittedBytes).toBe(body.length - 200);
	});

	it("drops a line cut by either edge of the window instead of keeping half of it", () => {
		const all = lines(100);
		const body = `${all.join("\n")}\n`;
		const window = readTranscriptWindow(write("ragged.jsonl", body), 205);
		const kept = window.text.split("\n").filter(Boolean);

		expect(kept.every((line) => all.includes(line))).toBe(true);
		expect(window.text.endsWith("\n")).toBe(true);
		expect(window.headBytes + window.tailBytes + window.omittedBytes).toBe(body.length);
	});

	it("throws for a missing file, like readFileSync", () => {
		expect(() => readTranscriptWindow(join(dir, "nope.jsonl"))).toThrow();
	});
});

describe("parseTranscriptFile over the read budget", () => {
	const record = (value: object) => JSON.stringify(value);
	const meta = record({ type: "session_meta", timestamp: "2026-12-01T09:00:00.000Z", payload: { id: "roll-big", cwd: "/w" } });
	const user = (text: string, at: string) =>
		record({ type: "response_item", timestamp: at, payload: { type: "message", role: "user", content: [{ type: "input_text", text }] } });
	const reply = (text: string, at: string) =>
		record({ type: "response_item", timestamp: at, payload: { type: "message", role: "assistant", content: [{ type: "output_text", text }] } });

	it("keeps the session header, the first request and the latest turn, and says what it skipped", () => {
		const filler = Array.from({ length: 2000 }, (_, i) => reply(`working step ${i}`, "2026-12-01T10:00:00.000Z"));
		const body = [
			meta,
			user("make the film posters", "2026-12-01T09:00:01.000Z"),
			...filler,
			user("now rebase on master", "2026-12-12T23:56:00.000Z"),
			reply("rebased cleanly", "2026-12-12T23:57:00.000Z"),
		].join("\n") + "\n";
		const path = write("rollout-big.jsonl", body);

		const parsed = parseTranscriptFile(path, undefined, undefined, 20_000);
		expect(parsed?.source).toBe("codex");
		expect(parsed?.sessionId).toBe("roll-big");
		expect(parsed?.cwd).toBe("/w");
		const turns = parsed?.turns ?? [];
		const userTexts = turns.map((turn) => turn.userText).filter(Boolean);
		expect(userTexts[0]).toBe("make the film posters");
		expect(userTexts[userTexts.length - 1]).toBe("now rebase on master");
		expect(turns[turns.length - 1]?.assistantText).toBe("rebased cleanly");
		expect(parsed?.fidelity.level).toBe("partial");
		expect(parsed?.fidelity.warnings[0]).toMatch(/read its first .* and last .*; the .* between them were skipped/);
	});

	it("leaves a transcript within the budget untouched", () => {
		const path = write("rollout-small.jsonl", `${meta}\n${user("hi", "2026-12-01T09:00:01.000Z")}\n`);
		const parsed = parseTranscriptFile(path);
		expect(parsed?.fidelity.warnings.some((w) => w.includes("skipped"))).toBe(false);
	});
});
