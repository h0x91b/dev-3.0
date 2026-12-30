/**
 * How a changed section of the system prompt goes to the provider. pi stores the whole new section (`system-cut.ts`), so
 * one new line used to send all of it again. Here a later version goes out as the parts that differ from the version
 * the request already states: files, headings, listed skills, and the lines of pi's own lists. Only the request
 * changes: the session keeps every version whole, and a part is worked out from what stands before it alone, so the same
 * branch gives the same bytes and the cached prefix holds. Whatever cannot be told apart safely goes whole.
 */
import { type CountedMessage, messageKey } from "./context-tokens";
import { PROFILE_SECTION } from "./system-cut";

/** Lists pi writes one rule or tool per line. */
const LINE_SECTIONS = new Set(["rules", "tools"]);
/** Below this a whole section costs less than telling its parts. */
const MIN_SECTION_CHARS = 400;
/** Changes past this share of the section say less than the section. */
const MAX_CHANGED_SHARE = 0.7;
const REMOVED_LINE_CHARS = 160;
/** A session saved with a shortened file can still replay it between two complete sections. */
const STORED_EXCERPT = "[64 KiB excerpt. All omitted instructions remain in force.";

const FILE_OPEN = /^<(project_instructions|user_global_instructions) path="([^"]*)"[^>]*>$/;
const FILE_CLOSE = /^<\/(project_instructions|user_global_instructions)>$/;
const SKILL_NAME = /^\s*<name>(.*)<\/name>$/;
const HEADING = /^#{1,6} \S/;

interface Part {
	/** The file it is in, when the section holds several. */
	file: string;
	/** Its heading, a skill's name, or the line itself. */
	name: string;
	text: string;
}

/** The parts of a section by a key unique in it; the lines around files are left out. */
export function sectionParts(section: string, text: string): Map<string, Part> {
	const parts = new Map<string, Part>();
	const inner = text.startsWith(`<${section}>\n`) && text.endsWith(`\n</${section}>`) ? text.slice(section.length + 3, -(section.length + 4)) : text;
	let file = "";
	let name = "";
	let lines: string[] = [];
	const close = () => {
		const body = lines.join("\n").trim();
		lines = [];
		if (!body) return;
		const base = `${file}\n${name}`;
		let key = base;
		for (let n = 2; parts.has(key); n++) key = `${base}\n${n}`;
		parts.set(key, { file, name, text: body });
	};
	const open = (nextFile: string, nextName: string) => {
		close();
		file = nextFile;
		name = nextName;
	};
	let fence: string | null = null;
	const all = inner.split("\n");
	for (let index = 0; index < all.length; index++) {
		const line = all[index];
		const opened = FILE_OPEN.exec(line);
		if (opened) {
			fence = null;
			open(opened[2], "");
		} else if (FILE_CLOSE.test(line)) {
			fence = null;
			open("", "");
			continue;
		} else if (section === "skills" && line.trim() === "<skill>") open("", `skill ${SKILL_NAME.exec(all[index + 1] ?? "")?.[1] ?? ""}`);
		else if (LINE_SECTIONS.has(section) && line.startsWith("- ")) open("", line);
		else {
			const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
			if (mark && fence === null) fence = mark;
			else if (mark && fence !== null && mark.startsWith(fence)) fence = null;
			else if (fence === null && HEADING.test(line)) open(file, line.trim());
		}
		lines.push(line);
		if (section === "skills" && line.trim() === "</skill>") open("", "");
	}
	close();
	return parts;
}

const nameOf = ({ file, name, text }: Part) => {
	const label = name || text.split("\n", 1)[0];
	const short = label.length > REMOVED_LINE_CHARS ? `${label.slice(0, REMOVED_LINE_CHARS)}…` : label;
	return file ? `${file} · ${short}` : short;
};

/** What `after` changes in `before`, as the model reads it; null where the whole section says it better. */
export function sectionChanges(section: string, before: string, after: string): string | null {
	if (section === PROFILE_SECTION || after.length < MIN_SECTION_CHARS) return null;
	// A heading beyond an excerpt is not necessarily a rule the user removed.
	if (before.includes(STORED_EXCERPT) || after.includes(STORED_EXCERPT)) return null;
	const was = sectionParts(section, before);
	const is = sectionParts(section, after);
	if (section === "project_context") {
		// An upgrade can name the same file relative to the checkout. Never revoke its rules under the old path.
		const paths = new Set(Array.from(is.values(), (part) => part.file));
		for (const { file } of was.values()) if (file && !paths.has(file)) return null;
	}
	// Two parts of one name: the model could not tell which one is meant.
	const named = new Map<string, Set<string>>();
	for (const [key, part] of [...was, ...is]) named.set(nameOf(part), (named.get(nameOf(part)) ?? new Set()).add(key));
	const touched = [...is].filter(([key, part]) => was.get(key)?.text !== part.text).concat([...was].filter(([key]) => !is.has(key)));
	if (touched.some(([, part]) => (named.get(nameOf(part))?.size ?? 0) > 1)) return null;
	const written = [...is].flatMap(([key, part]) => {
		const old = was.get(key);
		if (old?.text === part.text) return [];
		return [`[${old ? "changed" : "new"}]${part.file ? ` in ${part.file}` : ""}\n${part.text}`];
	});
	const removed = [...was].flatMap(([key, part]) => (is.has(key) ? [] : [`[removed] This no longer applies, do not follow it: ${nameOf(part)}`]));
	if (written.length + removed.length === 0) return null;
	const text = [
		`Updated system prompt section "${section}". Only its parts below changed, each up to the next heading: read them in place of the old ones. Everything else in the section stands as you have it.`,
		...written,
		...removed,
	].join("\n\n");
	return text.length > after.length * MAX_CHANGED_SHARE ? null : text;
}

/** One section as one system message of the request states it: whole (`null` removes it), or as changes. */
export interface SectionStatement {
	section: string;
	text: string | null;
	changes: boolean;
}

/** What each system message of `messages` says of the sections; one in `whole` says them as stored. */
function statements(messages: readonly CountedMessage[], whole: ReadonlySet<string>): Map<CountedMessage, SectionStatement[]> {
	const current = new Map<string, string>();
	const said = new Map<CountedMessage, SectionStatement[]>();
	messages.forEach((message, index) => {
		if (message.role !== "system" || !message.sections) return;
		said.set(message, Object.entries(message.sections).map(([section, text]) => {
			const before = current.get(section);
			if (text === null) current.delete(section);
			else current.set(section, text);
			const changes = index > 0 && text !== null && before !== undefined && !whole.has(messageKey(message)) ? sectionChanges(section, before, text) : null;
			return { section, text: changes ?? text, changes: changes !== null };
		}));
	});
	return said;
}

export const sectionStatements = (messages: readonly CountedMessage[], whole: ReadonlySet<string>): SectionStatement[] => [...statements(messages, whole).values()].flat();

/** `messages` as they go out. Changes are free text: were pi to merge the prompt into one, the last whole section and they would both stay. */
export function asChanges<M extends CountedMessage>(messages: readonly M[], whole: ReadonlySet<string>): M[] {
	const said = statements(messages, whole);
	return messages.map((message) => {
		const changed = (said.get(message) ?? []).filter(({ changes }) => changes);
		if (changed.length === 0) return message;
		const told = new Set(changed.map(({ section }) => section));
		const { sections, ...rest } = message;
		const left = Object.entries(sections ?? {}).filter(([section]) => !told.has(section));
		const text = changed.map((each) => each.text).join("\n\n");
		const content = Array.isArray(message.content) ? [...message.content, { type: "text", text }] : [message.content, text].filter(Boolean).join("\n\n");
		return { ...rest, content, ...(left.length > 0 ? { sections: Object.fromEntries(left) } : {}) } as M;
	});
}
