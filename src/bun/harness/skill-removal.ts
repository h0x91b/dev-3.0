/**
 * What takes one skill's text out of a chat's context at the user's word: every copy the next request would carry, and
 * nothing else. The session keeps the originals; each copy is replaced by a pi context edit. A user's message loses only
 * the block dev3 put there for their `/skill:`, never a word of theirs.
 */
import { createHash } from "node:crypto";
import type { ContextDraft, ContextProjectedEntry } from "./context-edit";
import { type BlockFoldRecord, FOLD_ENTRY_TYPE, foldedContent, isBlockFoldRecord, unloadedSkillMarker, type UserBlock } from "./context-fold";
import { tokensOf } from "./context-tokens";
import { type CatalogSkill, readsOf, recordOf, restoreOf, type SkillEntry, type SkillFile, type SkillMessage, type SkillView, textOf } from "./skill-lifecycle";

type Part = { type?: string; text?: unknown };
type Content = string | Part[];

const HEAD = /<skill name="([^"\n]*)" location="([^"\n]*)">\n/g;
const CLOSE = "\n</skill>";
/** Below this a text could hold a skill's body by chance. */
const MIN_BODY_CHARS = 200;

/** Where this skill's marked blocks lie in a text. `whole`: the text is dev3's own list of blocks, so one runs up to the next. */
export function skillBlocks(text: string, skill: Pick<CatalogSkill, "name" | "filePath">, body: string | null, whole: boolean): { start: number; end: number }[] {
	const heads = [...text.matchAll(HEAD)].filter((match) => match.index === 0 || text[match.index - 1] === "\n");
	const spans: { start: number; end: number }[] = [];
	heads.forEach((head, index) => {
		if (skill.filePath ? head[2] !== skill.filePath : head[1] !== skill.name) return;
		const start = head.index;
		if (start < (spans[spans.length - 1]?.end ?? 0)) return;
		const inner = start + head[0].length;
		// A skill may itself quote a closing tag: its known body says where the real one is.
		const known = body === null ? -1 : text.indexOf(body, inner);
		if (body !== null && known >= 0 && known - inner < 2_000 && text.startsWith(CLOSE, known + body.length)) {
			spans.push({ start, end: known + body.length + CLOSE.length });
			return;
		}
		const next = heads[index + 1]?.index ?? text.length;
		const close = whole ? text.lastIndexOf(CLOSE, next) : text.indexOf(CLOSE, inner - 1);
		if (close >= inner - 1) spans.push({ start, end: close + CLOSE.length });
	});
	return spans;
}

function cut(text: string, spans: readonly { start: number; end: number }[], marker: string): string {
	return [...spans].reverse().reduce((left, { start, end }) => left.slice(0, start) + marker + left.slice(end), text);
}

const partsOf = (content: unknown): Part[] => (typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? (content as Part[]) : []);

/** `content` with every text part passed through `change`; null when none changed. Images stay as they are. */
function changed(content: unknown, change: (text: string) => string): Content | null {
	let any = false;
	const parts = partsOf(content).map((part) => {
		if (part?.type !== "text" || typeof part.text !== "string") return part;
		const text = change(part.text);
		any ||= text !== part.text;
		return { ...part, text };
	});
	if (!any) return null;
	return typeof content === "string" ? String(parts[0].text) : parts;
}

function wholeText(text: string): string {
	return createHash("sha256").update(text).digest("hex");
}

/** The user's own `/skill:` message: its block goes as a fold record, so a later fold of the same message keeps it out. */
function invokedDrafts(entry: SkillEntry, folds: readonly BlockFoldRecord[], skill: CatalogSkill, body: string | null): ContextDraft[] | null {
	const content = entry.message?.content;
	const part = partsOf(content).findIndex((each) => each?.type === "text");
	const text = partsOf(content)[part]?.text;
	if (typeof text !== "string" || folds.some((fold) => fold.skill !== undefined)) return null;
	const [span] = skillBlocks(text, skill, body, false);
	if (!span || span.start !== 0) return null;
	const taken = text.slice(span.start, span.end);
	const block: UserBlock = { n: 0, kind: "fenced", part, ...span, bodyStart: span.start, bodyEnd: span.end, lines: taken.split("\n").length, chars: taken.length, sha256: wholeText(taken) };
	const record: BlockFoldRecord = { kind: "block", target: entry.id, block, summary: "", freedTokens: tokensOf(taken), skill: skill.name };
	const next = foldedContent(entry.id, content, [...folds, record]);
	return next === null ? null : [{ type: "context_edit", targetId: entry.id, replacement: { content: next as never } }, { type: "custom", customType: FOLD_ENTRY_TYPE, data: record }];
}

export function planSkillRemoval(view: SkillView, skill: CatalogSkill, file: SkillFile): ContextDraft[] {
	const body = "refused" in file ? null : file.body;
	const known = body !== null && body.length >= MIN_BODY_CHARS ? body : null;
	const marker = unloadedSkillMarker(skill.name);
	const reads = readsOf(view, skill);
	const folds = new Map<string, BlockFoldRecord[]>();
	const carriers = new Set<string>();
	for (const { type, customType, data } of view.branch) {
		if (type !== "custom" || customType !== FOLD_ENTRY_TYPE) continue;
		if (isBlockFoldRecord(data)) folds.set(data.target, [...(folds.get(data.target) ?? []), data]);
		else if (typeof (data as { from?: unknown } | undefined)?.from === "string") carriers.add((data as { from: string }).from);
	}
	const marked = (whole: boolean) => (text: string) => cut(text, skillBlocks(text, skill, body, whole), marker);
	const bare = (text: string) => (known === null ? text : text.split(known).join(marker));
	const replace = (id: string, content: Content | null): ContextDraft[] => (content === null ? [] : [{ type: "context_edit", targetId: id, replacement: { content: content as never } }]);

	const draftsOf = ({ sourceEntry, messages }: ContextProjectedEntry): ContextDraft[] => {
		const [message] = messages as readonly SkillMessage[];
		if (!message) return [];
		const source = sourceEntry as SkillEntry;
		const { id } = source;
		if (message.role === "toolResult") {
			const record = recordOf(message);
			const mine = (record?.skill === skill.name && record.body) || (!message.isError && reads.has(String(message.toolCallId)));
			// One the agent already shortened or dropped is no copy: its own summary stays.
			if (mine && textOf(message.content) === textOf(source.message?.content)) return replace(id, marker);
			return replace(id, changed(message.content, (text) => bare(marked(false)(text))));
		}
		if (source.type === "custom_message") return replace(id, changed(message.content, (text) => bare(marked(restoreOf(source) !== null)(text))));
		if (message.role !== "user") return [];
		return (carriers.has(id) ? null : invokedDrafts(source, folds.get(id) ?? [], skill, body)) ?? replace(id, changed(message.content, marked(false)));
	};
	return view.projection.flatMap(draftsOf);
}
