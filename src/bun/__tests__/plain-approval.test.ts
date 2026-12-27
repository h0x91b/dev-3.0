import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import type { HarnessApproval } from "../../shared/harness-conversation";
import { approvalDetail } from "../harness/approval-view";
import { inPlainWords } from "../plain-approval";

const root = mkdtempSync(join(tmpdir(), "dev3-plain-"));
const folder = join(root, "Quotes");
mkdirSync(folder);
afterAll(() => rmSync(root, { recursive: true, force: true }));

const ask = (...calls: [name: string, args: Record<string, unknown>][]): HarnessApproval => ({
	calls: calls.map(([name, args], index) => ({ toolCallId: `c${index}`, name, summary: name, gated: true, argsHash: "h", detail: approvalDetail({ id: `c${index}`, name, arguments: args }) }) as HarnessApproval["calls"][number]),
	parkedAt: "2026-12-27T10:00:00Z", expired: null, reviewable: true,
});
const files = (approval: HarnessApproval) => inPlainWords(approval, { path: folder, name: "Quotes" }).calls.map(({ file }) => file);

// The user says yes to what the card says: it must name a file he would lose, and a place that is not his folder.
it("says when a file is replaced and when it lies outside the folder, links included", () => {
	writeFileSync(join(folder, "old.txt"), "mine");
	mkdirSync(join(root, "elsewhere"));
	symlinkSync(join(root, "elsewhere"), join(folder, "link"));

	expect(files(ask(["write", { path: "new.csv", content: "a,b" }]))).toEqual([{ path: "new.csv", exists: false, content: "a,b" }]);
	expect(files(ask(["write", { path: "old.txt", content: "x" }]))).toMatchObject([{ exists: true }]);
	expect(files(ask(["write", { path: "../secret.txt", content: "x" }]))).toMatchObject([{ outside: true }]);
	expect(files(ask(["write", { path: "link/new.txt", content: "x" }]))).toMatchObject([{ outside: true, path: expect.stringContaining("elsewhere") }]);
});

it("keeps the full card for anything it cannot say whole", () => {
	const plain = ["write", { path: "a.txt", content: "x" }] as [string, Record<string, unknown>];
	for (const other of [
		["bash", { command: "rm -r ." }],
		["write", { path: "a.txt", content: "x", mode: "append" }],
		["write", { path: "~/.zshrc", content: "x" }],
		["write", { path: "a\u202Etxt.exe", content: "x" }],
	] as [string, Record<string, unknown>][]) expect(files(ask(plain, other))).toEqual([undefined, undefined]);
});
