/**
 * A permission question about files, put in plain words for a task that works right in the user's folder. It is read
 * from the very text the card would show, so the plain card can never leave out something the full one says.
 * decisions/2026/12/27/a-file-question-in-plain-words.md
 */
import { realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { HarnessApproval, HarnessApprovalCall, HarnessApprovalFile } from "../shared/harness-conversation";
import { visibleApprovalText } from "../shared/visible-text";

export interface PlainFolder {
	path: string;
	name: string;
}

/** What pi reads differently from how it looks: such a path keeps the full card. */
const READ_DIFFERENTLY = /^[@~]|^file:|⟨|[\u00A0\u2000-\u200A\u202F\u205F\u3000]/;

const onlyKeys = (value: object, keys: readonly string[]) => Object.keys(value).length === keys.length && keys.every((key) => key in value);

function changesOf(name: string, args: Record<string, unknown>): Pick<HarnessApprovalFile, "content" | "edits"> | null {
	if (name === "write") return onlyKeys(args, ["path", "content"]) && typeof args.content === "string" ? { content: visibleApprovalText(args.content) } : null;
	if (name !== "edit" || !onlyKeys(args, ["path", "edits"]) || !Array.isArray(args.edits) || args.edits.length === 0) return null;
	const edits: { before: string; after: string }[] = [];
	for (const edit of args.edits as unknown[]) {
		if (!edit || typeof edit !== "object" || !onlyKeys(edit, ["oldText", "newText"])) return null;
		const { oldText, newText } = edit as { oldText: unknown; newText: unknown };
		if (typeof oldText !== "string" || typeof newText !== "string") return null;
		edits.push({ before: visibleApprovalText(oldText), after: visibleApprovalText(newText) });
	}
	return { edits };
}

/** Where the file really is: links are followed as far as the path exists. */
function realPlace(path: string): string {
	try {
		return realpathSync(path);
	} catch {
		const parent = dirname(path);
		return parent === path ? path : join(realPlace(parent), basename(path));
	}
}

function exists(path: string): boolean {
	try {
		return statSync(path).isFile();
	} catch {
		return false;
	}
}

function fileOf(call: HarnessApprovalCall, folder: string): HarnessApprovalFile | null {
	if (!call.detail) return null;
	let args: unknown;
	try {
		args = JSON.parse(call.detail);
	} catch {
		return null;
	}
	if (!args || typeof args !== "object" || Array.isArray(args)) return null;
	const { path } = args as { path?: unknown };
	const changes = changesOf(call.name, args as Record<string, unknown>);
	if (!changes || typeof path !== "string" || !path.trim() || READ_DIFFERENTLY.test(path)) return null;
	const target = realPlace(resolve(folder, path));
	const inside = relative(realPlace(folder), target);
	const outside = !inside || inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside);
	return { path: visibleApprovalText(outside ? target : inside), exists: exists(target), ...(outside ? { outside: true as const } : {}), ...changes };
}

/** `approval` with its folder, and its files named when files are all it asks about. */
export function inPlainWords(approval: HarnessApproval, folder: PlainFolder): HarnessApproval {
	if (!approval.reviewable || approval.expired) return approval;
	const plain = { ...approval, folder: folder.name };
	const files = approval.calls.map((call) => fileOf(call, folder.path));
	if (!files.length || files.some((file) => !file)) return plain;
	return { ...plain, calls: approval.calls.map((call, index) => ({ ...call, file: files[index]! })) };
}
